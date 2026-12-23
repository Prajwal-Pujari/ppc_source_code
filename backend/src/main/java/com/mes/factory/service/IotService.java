package com.mes.factory.service;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.mes.factory.entity.postgres.VisionIotSettings;
import com.mes.factory.entity.postgres.VisionNcEscalation;
import com.mes.factory.exception.BusinessException;
import com.mes.factory.repository.postgres.VisionIotSettingsRepository;
import com.mes.factory.repository.postgres.VisionNcEscalationRepository;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.client.RestTemplate;

import java.io.File;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

@Service
public class IotService {

    private static final Logger log = LoggerFactory.getLogger(IotService.class);
    private static final Set<String> VALID_ALARM_MODES = Set.of(
            "VOICE_WITH_FALLBACK",
            "SIREN_ONLY",
            "ALTERNATE_SIREN_VOICE"
    );
    private static final int MAX_TTS_CACHE_SIZE = 40;

    private final RestTemplate restTemplate;
    private final ObjectMapper objectMapper;
    private final VisionIotSettingsRepository settingsRepository;
    private final VisionNcEscalationRepository escalationRepository;

    // Single-threaded daemon executor so audio uploads to ESP32 never collide and HTTP requests never block
    private final ExecutorService alarmExecutor = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "aqs-iot-alarm");
        t.setDaemon(true);
        return t;
    });

    // Cached RAW PCM clips (44.1kHz stereo s16le) by normalized phrase to avoid re-fetching Google TTS on repeats
    private final Map<String, byte[]> ttsRawCache = new ConcurrentHashMap<>();

    // Live runtime state for active NC alarm monitoring
    private final AtomicBoolean dispatchInFlight = new AtomicBoolean(false);
    private final AtomicInteger repeatCount = new AtomicInteger(0);
    private volatile UUID activeNcId = null;
    private volatile String activeNcCode = null;
    private volatile String activePartId = null;
    private volatile String activeDefectSummary = null;
    private volatile String activeSpokenPhrase = null;
    private volatile UUID silencedNcId = null;
    private volatile long lastDispatchEpochMs = 0L;
    private volatile OffsetDateTime lastFiredAt = null;
    private volatile String lastAction = null;
    private volatile String lastError = null;

    public IotService(
            ObjectMapper objectMapper,
            VisionIotSettingsRepository settingsRepository,
            VisionNcEscalationRepository escalationRepository
    ) {
        this.objectMapper = objectMapper;
        this.settingsRepository = settingsRepository;
        this.escalationRepository = escalationRepository;

        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(3000);
        factory.setReadTimeout(10000);
        this.restTemplate = new RestTemplate(factory);
    }

    @PreDestroy
    public void shutdown() {
        alarmExecutor.shutdownNow();
    }

    // -------------------------------------------------------------------------
    // Direct ESP32 Commands (Exact ESP32 Audio Announcer v15.0 HTTP Protocol)
    // -------------------------------------------------------------------------
    public void triggerDevice(String ipAddress, String sound) {
        String host = normalizeHost(ipAddress);
        String soundParam = (sound != null && !sound.isBlank())
                ? "?sound=" + URLEncoder.encode(sound.trim(), StandardCharsets.UTF_8)
                : "";
        String url = "http://" + host + "/trigger" + soundParam;
        try {
            log.info("Triggering IoT device at {}", url);
            String response = restTemplate.getForObject(url, String.class);
            log.info("IoT device response: {}", response);
        } catch (Exception e) {
            log.error("Failed to trigger IoT device at {}: {}", url, e.getMessage());
            throw new BusinessException(
                    "Could not connect to IoT device at " + host + ". Ensure it is powered on and connected to the same network.",
                    "IOT_CONNECTION_FAILED"
            );
        }
    }

    public void chimeDevice(String ipAddress) {
        String host = normalizeHost(ipAddress);
        String url = "http://" + host + "/chime";
        try {
            log.info("Sending confirmation chime to IoT device at {}", url);
            String response = restTemplate.getForObject(url, String.class);
            log.info("IoT chime response: {}", response);
        } catch (Exception e) {
            log.error("Failed to chime IoT device at {}: {}", url, e.getMessage());
            throw new BusinessException(
                    "Could not send chime to IoT device at " + host + ".",
                    "IOT_CONNECTION_FAILED"
            );
        }
    }

    public void speakToDevice(String ipAddress, String text) {
        String host = normalizeHost(ipAddress);
        if (text == null || text.isBlank()) {
            throw new BusinessException("Voice message text is required.", "VOICE_FAILED");
        }
        String cleanText = text.trim();
        try {
            byte[] rawBytes = synthesizeOrGetCachedRawPcm(cleanText);
            uploadRawPcmToEsp32(host, rawBytes);
        } catch (BusinessException be) {
            throw be;
        } catch (Exception e) {
            log.error("Failed to generate and upload voice message to {}: {}", host, e.getMessage(), e);
            throw new BusinessException("Failed to generate and send voice message: " + e.getMessage(), "VOICE_FAILED");
        }
    }

    public Map<String, Object> pingDevice(String ipAddress) {
        Map<String, Object> out = new LinkedHashMap<>();
        String host;
        try {
            host = normalizeHost(ipAddress);
        } catch (BusinessException e) {
            out.put("online", false);
            out.put("error", e.getMessage());
            return out;
        }

        String url = "http://" + host + "/status";
        try {
            String rawJson = restTemplate.getForObject(url, String.class);
            out.put("online", true);
            out.put("host", host);
            if (rawJson != null && !rawJson.isBlank()) {
                Map<String, Object> parsed = objectMapper.readValue(rawJson, new TypeReference<>() {});
                out.putAll(parsed);
            }
            return out;
        } catch (Exception e) {
            out.put("online", false);
            out.put("host", host);
            out.put("bluetoothConnected", false);
            out.put("error", "Unreachable (" + host + ")");
            return out;
        }
    }

    private byte[] synthesizeOrGetCachedRawPcm(String cleanText) throws Exception {
        String cacheKey = cleanText.toLowerCase(Locale.ROOT);
        byte[] cached = ttsRawCache.get(cacheKey);
        if (cached != null && cached.length > 0) {
            return cached;
        }

        File tempMp3 = null;
        File tempRaw = null;
        try {
            // 1. Download MP3 from Google TTS
            String encodedText = URLEncoder.encode(cleanText, StandardCharsets.UTF_8);
            String ttsUrl = "https://translate.google.com/translate_tts?ie=UTF-8&q=" + encodedText + "&tl=en&client=tw-ob";

            byte[] mp3Bytes = restTemplate.getForObject(ttsUrl, byte[].class);
            if (mp3Bytes == null || mp3Bytes.length == 0) {
                throw new BusinessException("Failed to download TTS audio", "TTS_FAILED");
            }

            tempMp3 = Files.createTempFile("aqs_tts_", ".mp3").toFile();
            Files.write(tempMp3.toPath(), mp3Bytes);

            // 2. Convert MP3 to RAW 44.1kHz 16-bit stereo PCM for ESP32 v15.0 /upload_tts
            tempRaw = Files.createTempFile("aqs_tts_", ".raw").toFile();

            ws.schild.jave.encode.AudioAttributes audio = new ws.schild.jave.encode.AudioAttributes();
            audio.setCodec("pcm_s16le");
            audio.setBitRate(1411200); // 44100 * 16 * 2
            audio.setChannels(2);
            audio.setSamplingRate(44100);

            ws.schild.jave.encode.EncodingAttributes attrs = new ws.schild.jave.encode.EncodingAttributes();
            attrs.setOutputFormat("s16le");
            attrs.setAudioAttributes(audio);

            ws.schild.jave.Encoder encoder = new ws.schild.jave.Encoder();
            encoder.encode(new ws.schild.jave.MultimediaObject(tempMp3), tempRaw, attrs);

            byte[] rawBytes = Files.readAllBytes(tempRaw.toPath());
            if (rawBytes.length == 0) {
                throw new BusinessException("Audio conversion produced empty PCM stream", "TTS_FAILED");
            }

            if (ttsRawCache.size() >= MAX_TTS_CACHE_SIZE) {
                ttsRawCache.clear();
            }
            ttsRawCache.put(cacheKey, rawBytes);
            return rawBytes;
        } finally {
            if (tempMp3 != null && tempMp3.exists()) {
                tempMp3.delete();
            }
            if (tempRaw != null && tempRaw.exists()) {
                tempRaw.delete();
            }
        }
    }

    private void uploadRawPcmToEsp32(String host, byte[] rawBytes) {
        String uploadUrl = "http://" + host + "/upload_tts";
        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_OCTET_STREAM);

        HttpEntity<byte[]> requestEntity = new HttpEntity<>(rawBytes, headers);
        log.info("Uploading RAW audio to ESP32: {} ({} bytes)", uploadUrl, rawBytes.length);
        restTemplate.postForObject(uploadUrl, requestEntity, String.class);
    }

    private String normalizeHost(String raw) {
        if (raw == null || raw.isBlank()) {
            throw new BusinessException("ESP32 IP address or hostname is required.", "IOT_INVALID_IP");
        }
        String cleaned = raw.trim();
        if (cleaned.toLowerCase(Locale.ROOT).startsWith("http://")) {
            cleaned = cleaned.substring(7);
        } else if (cleaned.toLowerCase(Locale.ROOT).startsWith("https://")) {
            cleaned = cleaned.substring(8);
        }
        int slashIdx = cleaned.indexOf('/');
        if (slashIdx >= 0) {
            cleaned = cleaned.substring(0, slashIdx);
        }
        cleaned = cleaned.trim();
        if (cleaned.isEmpty() || !cleaned.matches("^[a-zA-Z0-9._:-]+$")) {
            throw new BusinessException("Invalid ESP32 IP address or hostname: " + raw, "IOT_INVALID_IP");
        }
        return cleaned;
    }

    // -------------------------------------------------------------------------
    // Persistent IoT Settings (PostgreSQL: vision_iot_settings)
    // -------------------------------------------------------------------------
    public VisionIotSettings getOrCreateSettings() {
        List<VisionIotSettings> all = settingsRepository.findAll();
        if (!all.isEmpty()) {
            return all.get(0);
        }
        return settingsRepository.save(VisionIotSettings.builder().build());
    }

    public Map<String, Object> getSettingsDto() {
        VisionIotSettings s = getOrCreateSettings();
        Map<String, Object> dto = new LinkedHashMap<>();
        dto.put("id", s.getId());
        dto.put("enabled", Boolean.TRUE.equals(s.getEnabled()));
        dto.put("deviceIp", s.getDeviceIp());
        dto.put("soundFile", s.getSoundFile());
        dto.put("alarmMode", s.getAlarmMode());
        dto.put("autoTriggerOnNc", Boolean.TRUE.equals(s.getAutoTriggerOnNc()));
        dto.put("repeatIntervalSeconds", s.getRepeatIntervalSeconds() != null ? s.getRepeatIntervalSeconds() : 10);
        dto.put("voiceMessageTemplate", s.getVoiceMessageTemplate());
        dto.put("chimeOnNcClear", Boolean.TRUE.equals(s.getChimeOnNcClear()));
        dto.put("updatedAt", s.getUpdatedAt());
        return dto;
    }

    @Transactional
    public Map<String, Object> saveSettings(Map<String, Object> body) {
        VisionIotSettings s = getOrCreateSettings();

        if (body.containsKey("enabled")) {
            s.setEnabled(asBoolean(body.get("enabled"), Boolean.TRUE.equals(s.getEnabled())));
        }
        if (body.containsKey("deviceIp") && body.get("deviceIp") != null) {
            String rawIp = String.valueOf(body.get("deviceIp")).trim();
            if (!rawIp.isEmpty()) {
                s.setDeviceIp(normalizeHost(rawIp));
            }
        }
        if (body.containsKey("soundFile") && body.get("soundFile") != null) {
            String sf = String.valueOf(body.get("soundFile")).trim();
            if (!sf.isEmpty()) {
                s.setSoundFile(sf);
            }
        }
        if (body.containsKey("alarmMode") && body.get("alarmMode") != null) {
            String mode = String.valueOf(body.get("alarmMode")).trim().toUpperCase(Locale.ROOT);
            if (VALID_ALARM_MODES.contains(mode)) {
                s.setAlarmMode(mode);
            }
        }
        if (body.containsKey("autoTriggerOnNc")) {
            s.setAutoTriggerOnNc(asBoolean(body.get("autoTriggerOnNc"), Boolean.TRUE.equals(s.getAutoTriggerOnNc())));
        }
        if (body.containsKey("repeatIntervalSeconds") && body.get("repeatIntervalSeconds") != null) {
            int sec = asInt(body.get("repeatIntervalSeconds"), 10);
            s.setRepeatIntervalSeconds(Math.max(5, Math.min(300, sec)));
        }
        if (body.containsKey("voiceMessageTemplate") && body.get("voiceMessageTemplate") != null) {
            String tmpl = String.valueOf(body.get("voiceMessageTemplate")).trim();
            if (!tmpl.isEmpty()) {
                s.setVoiceMessageTemplate(tmpl.length() > 240 ? tmpl.substring(0, 240) : tmpl);
            }
        }
        if (body.containsKey("chimeOnNcClear")) {
            s.setChimeOnNcClear(asBoolean(body.get("chimeOnNcClear"), Boolean.TRUE.equals(s.getChimeOnNcClear())));
        }

        settingsRepository.save(s);
        log.info("Updated Vision IoT settings: enabled={}, ip={}, mode={}, autoNc={}, repeat={}s",
                s.getEnabled(), s.getDeviceIp(), s.getAlarmMode(), s.getAutoTriggerOnNc(), s.getRepeatIntervalSeconds());
        return getSettingsDto();
    }

    // -------------------------------------------------------------------------
    // Automated Vision NC Alarm Loop (Rings Until Supervisor Closes NC)
    // -------------------------------------------------------------------------
    public void onVisionNcRaised(VisionNcEscalation esc) {
        if (esc == null) return;
        try {
            VisionIotSettings s = getOrCreateSettings();
            String phrase = buildConciseDefectPhrase(esc, s.getVoiceMessageTemplate());

            this.activeNcId = esc.getId();
            this.activeNcCode = esc.getNcCode();
            this.activePartId = (esc.getDataMatrix() != null && !esc.getDataMatrix().isBlank())
                    ? esc.getDataMatrix() : esc.getPartId();
            this.activeDefectSummary = esc.getMissingOperationName();
            this.activeSpokenPhrase = phrase;
            this.silencedNcId = null;
            this.repeatCount.set(0);
            this.lastError = null;

            if (!Boolean.TRUE.equals(s.getEnabled()) || !Boolean.TRUE.equals(s.getAutoTriggerOnNc())) {
                log.info("Vision NC {} raised, but IoT auto-alarm is currently disabled.", esc.getNcCode());
                return;
            }
            if (s.getDeviceIp() == null || s.getDeviceIp().isBlank()) {
                return;
            }

            // Dispatch Beat #1 immediately on background executor
            scheduleAlarmBeat(s, esc, phrase);
        } catch (Exception e) {
            log.warn("Non-fatal error scheduling IoT alarm for NC {}: {}", esc.getNcCode(), e.getMessage());
        }
    }

    public void onVisionNcCleared(VisionNcEscalation esc) {
        try {
            // Confirm whether any other LOCKED NC remains
            Optional<VisionNcEscalation> remaining = escalationRepository.findFirstByStatusOrderByEscalatedAtDesc("LOCKED");
            if (remaining.isPresent()) {
                VisionNcEscalation next = remaining.get();
                this.activeNcId = next.getId();
                this.activeNcCode = next.getNcCode();
                this.activePartId = next.getDataMatrix() != null ? next.getDataMatrix() : next.getPartId();
                this.activeDefectSummary = next.getMissingOperationName();
                return;
            }

            String clearedCode = esc != null ? esc.getNcCode() : this.activeNcCode;
            clearActiveAlarmState();
            this.lastAction = "Stopped alarm (NC " + (clearedCode != null ? clearedCode : "") + " closed)";
            log.info("Vision NC {} cleared -> IoT alarm loop stopped immediately.", clearedCode);

            VisionIotSettings s = getOrCreateSettings();
            if (Boolean.TRUE.equals(s.getEnabled())
                    && Boolean.TRUE.equals(s.getChimeOnNcClear())
                    && s.getDeviceIp() != null && !s.getDeviceIp().isBlank()) {
                final String targetIp = s.getDeviceIp();
                alarmExecutor.submit(() -> {
                    try {
                        chimeDevice(targetIp);
                        this.lastFiredAt = OffsetDateTime.now();
                        this.lastAction = "All-clear chime sent (NC " + (clearedCode != null ? clearedCode : "") + " closed)";
                        this.lastError = null;
                    } catch (Exception ex) {
                        log.debug("All-clear chime failed for {}: {}", targetIp, ex.getMessage());
                    }
                });
            }
        } catch (Exception e) {
            log.warn("Non-fatal error stopping IoT alarm on NC clearance: {}", e.getMessage());
        }
    }

    /**
     * Background supervisor loop: while ANY Vision NC remains LOCKED (missing hole / missing thread),
     * continuously repeats the configured ESP32 alarm/voice every `repeatIntervalSeconds` until
     * Higher Authority closes (`CLEARED`) the NC!
     */
    @Scheduled(fixedDelay = 3000)
    public void pollAndRepeatActiveNcAlarm() {
        try {
            Optional<VisionNcEscalation> lockedOpt = escalationRepository.findFirstByStatusOrderByEscalatedAtDesc("LOCKED");
            if (lockedOpt.isEmpty()) {
                if (this.activeNcId != null) {
                    clearActiveAlarmState();
                }
                return;
            }

            VisionNcEscalation locked = lockedOpt.get();
            VisionIotSettings s = getOrCreateSettings();
            String phrase = buildConciseDefectPhrase(locked, s.getVoiceMessageTemplate());

            // Sync state (also recovers cleanly if server restarted while an NC was open)
            boolean isNewLock = this.activeNcId == null || !this.activeNcId.equals(locked.getId());
            if (isNewLock) {
                this.activeNcId = locked.getId();
                this.activeNcCode = locked.getNcCode();
                this.activePartId = (locked.getDataMatrix() != null && !locked.getDataMatrix().isBlank())
                        ? locked.getDataMatrix() : locked.getPartId();
                this.activeDefectSummary = locked.getMissingOperationName();
                this.activeSpokenPhrase = phrase;
                this.repeatCount.set(0);
                this.lastDispatchEpochMs = 0L;
            } else {
                this.activeSpokenPhrase = phrase;
            }

            if (!Boolean.TRUE.equals(s.getEnabled()) || !Boolean.TRUE.equals(s.getAutoTriggerOnNc())) {
                return;
            }
            if (s.getDeviceIp() == null || s.getDeviceIp().isBlank()) {
                return;
            }
            if (this.silencedNcId != null && this.silencedNcId.equals(locked.getId())) {
                return;
            }

            long intervalMs = Math.max(5, s.getRepeatIntervalSeconds() != null ? s.getRepeatIntervalSeconds() : 10) * 1000L;
            long elapsed = System.currentTimeMillis() - this.lastDispatchEpochMs;
            if (!dispatchInFlight.get() && (this.lastDispatchEpochMs == 0L || elapsed >= intervalMs)) {
                scheduleAlarmBeat(s, locked, phrase);
            }
        } catch (Exception e) {
            log.debug("IoT NC alarm poll tick skipped: {}", e.getMessage());
        }
    }

    private void scheduleAlarmBeat(VisionIotSettings s, VisionNcEscalation esc, String phrase) {
        if (!dispatchInFlight.compareAndSet(false, true)) {
            return;
        }
        this.lastDispatchEpochMs = System.currentTimeMillis();
        final String targetIp = s.getDeviceIp();
        final String soundFile = (s.getSoundFile() != null && !s.getSoundFile().isBlank())
                ? s.getSoundFile() : "emergency.raw";
        final String mode = (s.getAlarmMode() != null && VALID_ALARM_MODES.contains(s.getAlarmMode()))
                ? s.getAlarmMode() : "VOICE_WITH_FALLBACK";
        final UUID expectedNcId = esc.getId();
        final String ncCode = esc.getNcCode();

        alarmExecutor.submit(() -> {
            try {
                // Re-check that NC wasn't closed or silenced while queued
                if (this.activeNcId == null || !this.activeNcId.equals(expectedNcId)) {
                    return;
                }
                if (this.silencedNcId != null && this.silencedNcId.equals(expectedNcId)) {
                    return;
                }

                int beat = this.repeatCount.incrementAndGet();
                dispatchBeatAudio(targetIp, soundFile, mode, phrase, beat, ncCode);
                this.lastFiredAt = OffsetDateTime.now();
                this.lastDispatchEpochMs = System.currentTimeMillis();
                this.lastError = null;
            } catch (Exception ex) {
                this.lastError = ex.getMessage();
                this.lastDispatchEpochMs = System.currentTimeMillis();
                log.warn("IoT NC alarm dispatch failed for {} ({}): {}", ncCode, targetIp, ex.getMessage());
            } finally {
                dispatchInFlight.set(false);
            }
        });
    }

    private void dispatchBeatAudio(
            String targetIp,
            String soundFile,
            String mode,
            String phrase,
            int beat,
            String ncCode
    ) {
        if ("SIREN_ONLY".equals(mode)) {
            triggerDevice(targetIp, soundFile);
            this.lastAction = "Siren #" + beat + " (" + soundFile + ") for " + ncCode;
            return;
        }

        if ("ALTERNATE_SIREN_VOICE".equals(mode) && (beat % 2 == 1)) {
            triggerDevice(targetIp, soundFile);
            this.lastAction = "Siren #" + beat + " (alternate) for " + ncCode;
            return;
        }

        // VOICE_WITH_FALLBACK or even beat of ALTERNATE_SIREN_VOICE
        try {
            speakToDevice(targetIp, phrase);
            this.lastAction = "Voice #" + beat + ": \"" + phrase + "\" (" + ncCode + ")";
        } catch (Exception ttsOrUploadErr) {
            log.warn("Voice TTS failed for {} ({}). Falling back to built-in ESP32 siren.", ncCode, ttsOrUploadErr.getMessage());
            triggerDevice(targetIp, soundFile);
            this.lastAction = "Siren fallback #" + beat + " (" + soundFile + ") for " + ncCode;
        }
    }

    /**
     * Builds a short <= 2.5s spoken phrase that fits comfortably inside the ESP32 v15.0
     * 11,025 Hz IMA-ADPCM buffer (31,200 samples ~ 2.65s after pre-pad) without clipping.
     */
    public String buildConciseDefectPhrase(VisionNcEscalation esc, String template) {
        String combined = ((esc.getMissingOperationName() != null ? esc.getMissingOperationName() : "") + " " +
                (esc.getDefectType() != null ? esc.getDefectType() : "") + " " +
                (esc.getAiClass() != null ? esc.getAiClass() : "")).toLowerCase(Locale.ROOT);

        boolean missingThread = combined.contains("thread") || combined.contains("m6");
        boolean missingHole = combined.contains("hole") || combined.contains("holset") || combined.contains("micro");

        String defectLabel;
        if (missingThread && missingHole) {
            defectLabel = "Missing thread and hole.";
        } else if (missingThread) {
            defectLabel = "Missing thread.";
        } else if (missingHole) {
            defectLabel = "Missing hole.";
        } else {
            defectLabel = "Quality defect found.";
        }

        String tmpl = (template == null || template.isBlank()) ? "Alert! {defect}" : template.trim();
        if (tmpl.contains("{defect}")) {
            return tmpl.replace("{defect}", defectLabel);
        }
        return tmpl;
    }

    public Map<String, Object> silenceActiveAlarm() {
        Optional<VisionNcEscalation> lockedOpt = escalationRepository.findFirstByStatusOrderByEscalatedAtDesc("LOCKED");
        if (lockedOpt.isPresent()) {
            this.silencedNcId = lockedOpt.get().getId();
            this.lastAction = "Manually silenced for " + lockedOpt.get().getNcCode() + " (NC still LOCKED)";
        }
        return getRuntimeStatus();
    }

    public Map<String, Object> resumeActiveAlarm() {
        this.silencedNcId = null;
        this.lastDispatchEpochMs = 0L; // Trigger immediately on next scheduler tick
        this.lastAction = "Alarm resumed";
        return getRuntimeStatus();
    }

    public Map<String, Object> getRuntimeStatus() {
        VisionIotSettings s = getOrCreateSettings();
        Optional<VisionNcEscalation> lockedOpt = escalationRepository.findFirstByStatusOrderByEscalatedAtDesc("LOCKED");

        boolean hasActiveNc = lockedOpt.isPresent();
        VisionNcEscalation locked = lockedOpt.orElse(null);
        boolean silenced = hasActiveNc && this.silencedNcId != null && this.silencedNcId.equals(locked.getId());
        boolean ringing = hasActiveNc
                && Boolean.TRUE.equals(s.getEnabled())
                && Boolean.TRUE.equals(s.getAutoTriggerOnNc())
                && !silenced;

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("enabled", Boolean.TRUE.equals(s.getEnabled()));
        out.put("autoTriggerOnNc", Boolean.TRUE.equals(s.getAutoTriggerOnNc()));
        out.put("deviceIp", s.getDeviceIp());
        out.put("alarmMode", s.getAlarmMode());
        out.put("repeatIntervalSeconds", s.getRepeatIntervalSeconds());
        out.put("hasActiveNc", hasActiveNc);
        out.put("ringing", ringing);
        out.put("silenced", silenced);
        out.put("activeNcId", locked != null ? locked.getId() : null);
        out.put("activeNcCode", locked != null ? locked.getNcCode() : null);
        out.put("activePartId", locked != null ? (locked.getDataMatrix() != null ? locked.getDataMatrix() : locked.getPartId()) : null);
        out.put("activeDefect", locked != null ? locked.getMissingOperationName() : null);
        out.put("activeSpokenPhrase", locked != null ? buildConciseDefectPhrase(locked, s.getVoiceMessageTemplate()) : null);
        out.put("repeatCount", hasActiveNc ? this.repeatCount.get() : 0);
        out.put("lastFiredAt", this.lastFiredAt);
        out.put("lastAction", this.lastAction);
        out.put("lastError", this.lastError);
        return out;
    }

    private void clearActiveAlarmState() {
        this.activeNcId = null;
        this.activeNcCode = null;
        this.activePartId = null;
        this.activeDefectSummary = null;
        this.activeSpokenPhrase = null;
        this.silencedNcId = null;
        this.repeatCount.set(0);
        this.lastDispatchEpochMs = 0L;
    }

    private boolean asBoolean(Object v, boolean fallback) {
        if (v == null) return fallback;
        if (v instanceof Boolean b) return b;
        return Boolean.parseBoolean(String.valueOf(v));
    }

    private int asInt(Object v, int fallback) {
        if (v == null) return fallback;
        if (v instanceof Number n) return n.intValue();
        try {
            return Integer.parseInt(String.valueOf(v).trim());
        } catch (Exception e) {
            return fallback;
        }
    }
}
