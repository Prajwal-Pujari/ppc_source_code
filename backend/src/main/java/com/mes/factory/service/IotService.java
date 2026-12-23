package com.mes.factory.service;

import com.mes.factory.entity.postgres.VisionIotSettings;
import com.mes.factory.entity.postgres.VisionNcEscalation;
import com.mes.factory.exception.BusinessException;
import com.mes.factory.repository.postgres.VisionIotSettingsRepository;
import com.mes.factory.repository.postgres.VisionNcEscalationRepository;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.client.RestTemplate;

import java.io.File;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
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
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.locks.LockSupport;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

@Service
public class IotService {

    private static final Logger log = LoggerFactory.getLogger(IotService.class);

    // ESP32 Wi-Fi GPIO25 DAC Audio Streaming Parameters (matches ESP32 firmware exactly)
    private static final int SAMPLE_RATE = 44100;
    private static final int MAX_MONO_SAMPLES_PER_PACKET = 512;
    private static final int PACKET_BYTES = MAX_MONO_SAMPLES_PER_PACKET * 2; // 1024 bytes (signed 16-bit LE mono)
    private static final long PACKET_DURATION_NANOS = 11_609_977L; // 512 / 44100 sec = 11.61 ms
    private static final int DEFAULT_UDP_PORT = 12345;
    private static final int MAX_TTS_CACHE_SIZE = 40;

    private static final Pattern ESP32_VOL_PATTERN = Pattern.compile("id=['\"]v['\"]>(\\d+)%");
    private static final Set<String> VALID_ALARM_MODES = Set.of(
            "VOICE_WITH_FALLBACK",
            "SIREN_ONLY",
            "ALTERNATE_SIREN_VOICE"
    );

    private final RestTemplate restTemplate;
    private final VisionIotSettingsRepository settingsRepository;
    private final VisionNcEscalationRepository escalationRepository;

    // Single-threaded daemon executor so automatic NC alarms run asynchronously without blocking HTTP calls
    private final ExecutorService alarmExecutor = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "aqs-iot-udp-alarm");
        t.setDaemon(true);
        return t;
    });

    // Cached 44.1kHz 16-bit signed MONO PCM clips
    private final Map<String, byte[]> ttsMonoPcmCache = new ConcurrentHashMap<>();
    private final Map<String, byte[]> builtInSoundCache = new ConcurrentHashMap<>();

    // Preemptible UDP playback synchronization (allows stopping active audio within 12 ms on NC clear/mute)
    private final Object udpStreamLock = new Object();
    private final AtomicLong playbackGeneration = new AtomicLong(0);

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
            VisionIotSettingsRepository settingsRepository,
            VisionNcEscalationRepository escalationRepository
    ) {
        this.settingsRepository = settingsRepository;
        this.escalationRepository = escalationRepository;

        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(2500);
        factory.setReadTimeout(8000);
        this.restTemplate = new RestTemplate(factory);
    }

    @PreDestroy
    public void shutdown() {
        playbackGeneration.incrementAndGet();
        alarmExecutor.shutdownNow();
    }

    // -------------------------------------------------------------------------
    // Direct ESP32 Commands (Wi-Fi UDP 12345 44.1kHz Mono PCM + HTTP /vol)
    // -------------------------------------------------------------------------
    public void triggerDevice(String ipAddress, Integer udpPort, String sound) {
        String host = normalizeHost(ipAddress);
        int port = resolveUdpPort(udpPort);
        String soundKey = (sound == null || sound.isBlank()) ? "emergency.raw" : sound.trim();

        try {
            byte[] pcm = getBuiltInSoundPcm(soundKey);
            log.info("Streaming built-in alarm '{}' to ESP32 UDP {}:{} ({} bytes)", soundKey, extractUdpHost(host), port, pcm.length);
            streamMonoPcmOverUdp(host, port, pcm);
        } catch (BusinessException be) {
            throw be;
        } catch (Exception e) {
            log.error("Failed to stream alarm to ESP32 {}:{}: {}", host, port, e.getMessage());
            throw new BusinessException(
                    "Could not stream alarm to ESP32 at " + host + ":" + port + ". Verify IP address and Wi-Fi connection.",
                    "IOT_CONNECTION_FAILED"
            );
        }
    }

    public void chimeDevice(String ipAddress, Integer udpPort) {
        String host = normalizeHost(ipAddress);
        int port = resolveUdpPort(udpPort);
        try {
            byte[] pcm = getBuiltInSoundPcm("chime");
            log.info("Streaming all-clear chime to ESP32 UDP {}:{} ({} bytes)", extractUdpHost(host), port, pcm.length);
            streamMonoPcmOverUdp(host, port, pcm);
        } catch (BusinessException be) {
            throw be;
        } catch (Exception e) {
            log.error("Failed to stream chime to ESP32 {}:{}: {}", host, port, e.getMessage());
            throw new BusinessException("Could not stream chime to ESP32 at " + host + ":" + port + ".", "IOT_CONNECTION_FAILED");
        }
    }

    public void speakToDevice(String ipAddress, Integer udpPort, String text) {
        String host = normalizeHost(ipAddress);
        int port = resolveUdpPort(udpPort);
        if (text == null || text.isBlank()) {
            throw new BusinessException("Voice message text is required.", "VOICE_FAILED");
        }
        String cleanText = text.trim();
        try {
            byte[] monoPcm = synthesizeOrGetCachedMonoPcm(cleanText);
            log.info("Streaming voice TTS '{}' to ESP32 UDP {}:{} ({} bytes)", cleanText, extractUdpHost(host), port, monoPcm.length);
            streamMonoPcmOverUdp(host, port, monoPcm);
        } catch (BusinessException be) {
            throw be;
        } catch (Exception e) {
            log.error("Failed to generate and stream voice message to {}:{}: {}", host, port, e.getMessage(), e);
            throw new BusinessException("Failed to generate and stream voice message: " + e.getMessage(), "VOICE_FAILED");
        }
    }

    public int setDeviceVolume(String ipAddress, int volumePercent) {
        String host = normalizeHost(ipAddress);
        int clamped = Math.max(0, Math.min(100, volumePercent));
        String url = "http://" + host + "/vol?v=" + clamped;
        try {
            String resp = restTemplate.getForObject(url, String.class);
            if (resp != null && !resp.isBlank()) {
                try {
                    return Integer.parseInt(resp.trim());
                } catch (NumberFormatException ignored) {
                }
            }
            return clamped;
        } catch (Exception e) {
            log.error("Failed to set ESP32 volume at {}: {}", url, e.getMessage());
            throw new BusinessException("Could not reach ESP32 volume endpoint at " + host + ".", "IOT_CONNECTION_FAILED");
        }
    }

    public void stopCurrentAudio() {
        playbackGeneration.incrementAndGet();
    }

    public Map<String, Object> pingDevice(String ipAddress, Integer udpPort) {
        Map<String, Object> out = new LinkedHashMap<>();
        String host;
        try {
            host = normalizeHost(ipAddress);
        } catch (BusinessException e) {
            out.put("online", false);
            out.put("error", e.getMessage());
            return out;
        }

        int port = resolveUdpPort(udpPort);
        String url = "http://" + host + "/";
        try {
            String html = restTemplate.getForObject(url, String.class);
            Integer parsedVolume = null;
            if (html != null) {
                Matcher m = ESP32_VOL_PATTERN.matcher(html);
                if (m.find()) {
                    parsedVolume = Integer.parseInt(m.group(1));
                }
            }
            out.put("online", true);
            out.put("host", host);
            out.put("ip", extractUdpHost(host));
            out.put("udpPort", port);
            out.put("mode", "WIFI_DAC_UDP");
            out.put("outputPin", "GPIO25 (DAC1)");
            out.put("status", "ONLINE");
            if (parsedVolume != null) {
                out.put("volumePercent", parsedVolume);
            }
            return out;
        } catch (Exception e) {
            out.put("online", false);
            out.put("host", host);
            out.put("udpPort", port);
            out.put("mode", "WIFI_DAC_UDP");
            out.put("error", "Unreachable (" + host + ") — check ESP32 power & Wi-Fi");
            return out;
        }
    }

    // -------------------------------------------------------------------------
    // Real-Time Paced UDP PCM Streamer (44.1 kHz, 16-bit Signed LE Mono)
    // -------------------------------------------------------------------------
    private void streamMonoPcmOverUdp(String host, int udpPort, byte[] pcmBytes) throws Exception {
        if (pcmBytes == null || pcmBytes.length == 0) {
            return;
        }
        String udpHost = extractUdpHost(host);
        InetAddress addr = InetAddress.getByName(udpHost);

        // Preempt any currently playing audio clip cleanly within 12 ms
        long myGen = playbackGeneration.incrementAndGet();

        synchronized (udpStreamLock) {
            if (playbackGeneration.get() != myGen) {
                return;
            }

            try (DatagramSocket socket = new DatagramSocket()) {
                byte[] silencePkt = new byte[PACKET_BYTES];

                // 1. Short 3-packet (~35ms) silence pre-roll to gently wake DAC & pre-fill DMA jitter buffer
                for (int p = 0; p < 3; p++) {
                    if (playbackGeneration.get() != myGen) {
                        return;
                    }
                    socket.send(new DatagramPacket(silencePkt, PACKET_BYTES, addr, udpPort));
                    LockSupport.parkNanos(2_000_000L);
                }

                // 2. Stream audio packets with drift-free System.nanoTime() pacing (11.61 ms per 512 mono samples)
                long startNanos = System.nanoTime();
                int totalBytes = pcmBytes.length;
                byte[] pktBuf = new byte[PACKET_BYTES];
                int packetIndex = 0;

                for (int offset = 0; offset < totalBytes; offset += PACKET_BYTES) {
                    if (playbackGeneration.get() != myGen) {
                        // Send 2 quick silent packets so DAC smoothly returns to mid-scale with zero pop
                        socket.send(new DatagramPacket(silencePkt, PACKET_BYTES, addr, udpPort));
                        socket.send(new DatagramPacket(silencePkt, PACKET_BYTES, addr, udpPort));
                        return;
                    }

                    int len = Math.min(PACKET_BYTES, totalBytes - offset);
                    System.arraycopy(pcmBytes, offset, pktBuf, 0, len);
                    if (len < PACKET_BYTES) {
                        // Pad final partial packet with zero silence so no click/artifact occurs
                        java.util.Arrays.fill(pktBuf, len, PACKET_BYTES, (byte) 0);
                    }

                    // Keep 2 packets ahead in the ESP32's 16-packet DMA buffer, then pace strictly at 44,100 Hz
                    if (packetIndex >= 2) {
                        long targetNanos = startNanos + (long) (packetIndex - 1) * PACKET_DURATION_NANOS;
                        long remaining = targetNanos - System.nanoTime();
                        if (remaining > 500_000L) {
                            LockSupport.parkNanos(remaining);
                        }
                    }

                    socket.send(new DatagramPacket(pktBuf, PACKET_BYTES, addr, udpPort));
                    packetIndex++;
                }

                // 3. 3-packet (~35ms) trailing silence so DAC parks cleanly before ESP32 idle timeout (250ms)
                for (int p = 0; p < 3; p++) {
                    long targetNanos = startNanos + (long) (packetIndex - 1) * PACKET_DURATION_NANOS;
                    long remaining = targetNanos - System.nanoTime();
                    if (remaining > 500_000L) {
                        LockSupport.parkNanos(remaining);
                    }
                    socket.send(new DatagramPacket(silencePkt, PACKET_BYTES, addr, udpPort));
                    packetIndex++;
                }
            }
        }
    }

    // -------------------------------------------------------------------------
    // Offline Studio-Clean PCM Audio Synthesizers (44.1 kHz, 16-bit Signed Mono)
    // -------------------------------------------------------------------------
    private byte[] getBuiltInSoundPcm(String soundKey) {
        String key = soundKey.toLowerCase(Locale.ROOT);
        return builtInSoundCache.computeIfAbsent(key, k -> {
            if (k.contains("chime")) {
                return synthesizeConfirmationChimePcm();
            }
            if (k.contains("finish") || k.contains("buzzer") || k.contains("horn")) {
                return synthesizeUrgentBuzzerPcm();
            }
            return synthesizeEmergencySirenPcm();
        });
    }

    /**
     * Two-cycle industrial emergency siren (650 Hz <-> 1380 Hz, ~2.2 seconds, 44.1 kHz mono s16le).
     */
    private byte[] synthesizeEmergencySirenPcm() {
        double durationSec = 2.2;
        int totalSamples = (int) (SAMPLE_RATE * durationSec);
        byte[] pcm = new byte[totalSamples * 2];
        double phase = 0.0;
        double fadeSamples = SAMPLE_RATE * 0.025; // 25 ms click-free fade

        for (int i = 0; i < totalSamples; i++) {
            double t = (double) i / SAMPLE_RATE;
            // Smooth sinusoidal frequency sweep (~0.91 Hz => 2 full rises/falls in 2.2s)
            double sweep = 0.5 - 0.5 * Math.cos(2.0 * Math.PI * 0.91 * t);
            double freq = 650.0 + sweep * 730.0; // 650 Hz -> 1380 Hz -> 650 Hz
            phase += 2.0 * Math.PI * freq / SAMPLE_RATE;
            if (phase >= 2.0 * Math.PI) phase -= 2.0 * Math.PI;

            // Rich fundamental + gentle 2nd harmonic for high intelligibility on AUX speakers
            double wave = 0.84 * Math.sin(phase) + 0.16 * Math.sin(2.0 * phase);

            double env = 1.0;
            if (i < fadeSamples) {
                env = i / fadeSamples;
            } else if (i > totalSamples - fadeSamples) {
                env = (totalSamples - i) / fadeSamples;
            }

            short sample = (short) Math.max(-32767, Math.min(32767, Math.round(wave * env * 26000.0)));
            pcm[i * 2] = (byte) (sample & 0xFF);
            pcm[i * 2 + 1] = (byte) ((sample >> 8) & 0xFF);
        }
        return pcm;
    }

    /**
     * Four punchy dual-tone shop-floor alert beeps (880 Hz + 1320 Hz, ~1.35 seconds, 44.1 kHz mono s16le).
     */
    private byte[] synthesizeUrgentBuzzerPcm() {
        int beepOn = (int) (SAMPLE_RATE * 0.22);
        int beepOff = (int) (SAMPLE_RATE * 0.11);
        int cycle = beepOn + beepOff;
        int cycles = 4;
        int totalSamples = cycle * cycles;
        byte[] pcm = new byte[totalSamples * 2];
        double ramp = SAMPLE_RATE * 0.012;

        for (int i = 0; i < totalSamples; i++) {
            int pos = i % cycle;
            short sample = 0;
            if (pos < beepOn) {
                double t = (double) pos / SAMPLE_RATE;
                double wave = 0.65 * Math.sin(2.0 * Math.PI * 880.0 * t)
                        + 0.35 * Math.sin(2.0 * Math.PI * 1320.0 * t);
                double env = 1.0;
                if (pos < ramp) env = pos / ramp;
                else if (pos > beepOn - ramp) env = (beepOn - pos) / ramp;
                sample = (short) Math.max(-32767, Math.min(32767, Math.round(wave * env * 25500.0)));
            }
            pcm[i * 2] = (byte) (sample & 0xFF);
            pcm[i * 2 + 1] = (byte) ((sample >> 8) & 0xFF);
        }
        return pcm;
    }

    /**
     * Pleasant two-tone confirmation chime (D5 587.33 Hz -> A5 880 Hz) for NC All-Clear.
     */
    private byte[] synthesizeConfirmationChimePcm() {
        int s1 = (int) (SAMPLE_RATE * 0.18);
        int gap = (int) (SAMPLE_RATE * 0.035);
        int s2 = (int) (SAMPLE_RATE * 0.32);
        int total = s1 + gap + s2;
        byte[] pcm = new byte[total * 2];

        for (int i = 0; i < total; i++) {
            double val = 0.0;
            if (i < s1) {
                double t = (double) i / SAMPLE_RATE;
                double env = Math.min(1.0, i / 400.0) * Math.exp(-3.5 * t);
                val = Math.sin(2.0 * Math.PI * 587.33 * t) * env * 22000.0;
            } else if (i >= s1 + gap) {
                int j = i - (s1 + gap);
                double t = (double) j / SAMPLE_RATE;
                double env = Math.min(1.0, j / 400.0) * Math.exp(-4.0 * t);
                val = Math.sin(2.0 * Math.PI * 880.0 * t) * env * 24000.0;
            }
            short sample = (short) Math.max(-32767, Math.min(32767, Math.round(val)));
            pcm[i * 2] = (byte) (sample & 0xFF);
            pcm[i * 2 + 1] = (byte) ((sample >> 8) & 0xFF);
        }
        return pcm;
    }

    // -------------------------------------------------------------------------
    // Google TTS -> JAVE2 FFmpeg -> 44.1 kHz 16-bit Signed MONO PCM
    // -------------------------------------------------------------------------
    private byte[] synthesizeOrGetCachedMonoPcm(String cleanText) throws Exception {
        String cacheKey = cleanText.toLowerCase(Locale.ROOT);
        byte[] cached = ttsMonoPcmCache.get(cacheKey);
        if (cached != null && cached.length > 0) {
            return cached;
        }

        File tempMp3 = null;
        File tempRaw = null;
        try {
            String encodedText = URLEncoder.encode(cleanText, StandardCharsets.UTF_8);
            String ttsUrl = "https://translate.google.com/translate_tts?ie=UTF-8&q=" + encodedText + "&tl=en&client=tw-ob";

            byte[] mp3Bytes = restTemplate.getForObject(ttsUrl, byte[].class);
            if (mp3Bytes == null || mp3Bytes.length == 0) {
                throw new BusinessException("Failed to download TTS audio", "TTS_FAILED");
            }

            tempMp3 = Files.createTempFile("aqs_tts_", ".mp3").toFile();
            Files.write(tempMp3.toPath(), mp3Bytes);

            tempRaw = Files.createTempFile("aqs_tts_", ".raw").toFile();

            // Convert MP3 -> 44,100 Hz, 16-bit signed LE, 1-channel MONO PCM (exact format for ESP32 UDP 12345!)
            ws.schild.jave.encode.AudioAttributes audio = new ws.schild.jave.encode.AudioAttributes();
            audio.setCodec("pcm_s16le");
            audio.setBitRate(705600); // 44100 * 16 * 1 (mono)
            audio.setChannels(1);
            audio.setSamplingRate(SAMPLE_RATE);

            ws.schild.jave.encode.EncodingAttributes attrs = new ws.schild.jave.encode.EncodingAttributes();
            attrs.setOutputFormat("s16le");
            attrs.setAudioAttributes(audio);

            ws.schild.jave.process.ffmpeg.DefaultFFMPEGLocator locator =
                    new ws.schild.jave.process.ffmpeg.DefaultFFMPEGLocator();
            File ffmpegBin = new File(locator.getExecutablePath());
            if (ffmpegBin.exists() && !ffmpegBin.canExecute()) {
                ffmpegBin.setExecutable(true, false);
            }

            ws.schild.jave.Encoder encoder = new ws.schild.jave.Encoder(locator);
            try {
                encoder.encode(new ws.schild.jave.MultimediaObject(tempMp3), tempRaw, attrs);
            } catch (Exception firstErr) {
                // Retry once after explicitly fixing +x on extracted Linux FFmpeg binary
                if (ffmpegBin.exists()) {
                    ffmpegBin.setExecutable(true, false);
                }
                encoder.encode(new ws.schild.jave.MultimediaObject(tempMp3), tempRaw, attrs);
            }

            byte[] rawBytes = Files.readAllBytes(tempRaw.toPath());
            if (rawBytes.length == 0) {
                throw new BusinessException("Audio conversion produced empty PCM stream", "TTS_FAILED");
            }

            if (ttsMonoPcmCache.size() >= MAX_TTS_CACHE_SIZE) {
                ttsMonoPcmCache.clear();
            }
            ttsMonoPcmCache.put(cacheKey, rawBytes);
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

    private String extractUdpHost(String normalizedHost) {
        int colonIdx = normalizedHost.indexOf(':');
        return colonIdx > 0 ? normalizedHost.substring(0, colonIdx) : normalizedHost;
    }

    private int resolveUdpPort(Integer requestedPort) {
        if (requestedPort != null && requestedPort >= 1 && requestedPort <= 65535) {
            return requestedPort;
        }
        VisionIotSettings s = getOrCreateSettings();
        Integer saved = s.getUdpPort();
        return (saved != null && saved >= 1 && saved <= 65535) ? saved : DEFAULT_UDP_PORT;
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
        dto.put("udpPort", s.getUdpPort() != null ? s.getUdpPort() : DEFAULT_UDP_PORT);
        dto.put("volumePercent", s.getVolumePercent() != null ? s.getVolumePercent() : 80);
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
        if (body.containsKey("udpPort") && body.get("udpPort") != null) {
            int p = asInt(body.get("udpPort"), DEFAULT_UDP_PORT);
            s.setUdpPort(Math.max(1, Math.min(65535, p)));
        }
        if (body.containsKey("volumePercent") && body.get("volumePercent") != null) {
            int v = asInt(body.get("volumePercent"), 80);
            s.setVolumePercent(Math.max(0, Math.min(100, v)));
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

        // Best-effort sync ESP32 volume asynchronously when saved
        if (s.getDeviceIp() != null && !s.getDeviceIp().isBlank() && s.getVolumePercent() != null) {
            final String targetIp = s.getDeviceIp();
            final int vol = s.getVolumePercent();
            alarmExecutor.submit(() -> {
                try {
                    setDeviceVolume(targetIp, vol);
                } catch (Exception ignored) {
                }
            });
        }

        log.info("Updated Vision IoT settings: enabled={}, ip={}:{}, vol={}%, mode={}, autoNc={}, repeat={}s",
                s.getEnabled(), s.getDeviceIp(), s.getUdpPort(), s.getVolumePercent(),
                s.getAlarmMode(), s.getAutoTriggerOnNc(), s.getRepeatIntervalSeconds());
        return getSettingsDto();
    }

    // -------------------------------------------------------------------------
    // Automated Vision NC Alarm Loop (Rings Until Supervisor Closes NC)
    // -------------------------------------------------------------------------
    public void onVisionNcRaised(VisionNcEscalation esc) {
        if (esc == null) return;
        try {
            VisionIotSettings s = getOrCreateSettings();
            String phrase = buildDefectVoicePhrase(esc, s.getVoiceMessageTemplate());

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

            scheduleAlarmBeat(s, esc, phrase);
        } catch (Exception e) {
            log.warn("Non-fatal error scheduling IoT alarm for NC {}: {}", esc.getNcCode(), e.getMessage());
        }
    }

    public void onVisionNcCleared(VisionNcEscalation esc) {
        try {
            // Immediately stop any active alarm audio packet stream within 12 ms
            stopCurrentAudio();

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
            this.lastAction = "Stopped alarm immediately (NC " + (clearedCode != null ? clearedCode : "") + " closed)";
            log.info("Vision NC {} cleared -> IoT UDP alarm loop stopped immediately.", clearedCode);

            VisionIotSettings s = getOrCreateSettings();
            if (Boolean.TRUE.equals(s.getEnabled())
                    && Boolean.TRUE.equals(s.getChimeOnNcClear())
                    && s.getDeviceIp() != null && !s.getDeviceIp().isBlank()) {
                final String targetIp = s.getDeviceIp();
                final int port = resolveUdpPort(s.getUdpPort());
                alarmExecutor.submit(() -> {
                    try {
                        chimeDevice(targetIp, port);
                        this.lastFiredAt = OffsetDateTime.now();
                        this.lastAction = "All-clear chime played (NC " + (clearedCode != null ? clearedCode : "") + " closed)";
                        this.lastError = null;
                    } catch (Exception ex) {
                        log.debug("All-clear chime failed for {}:{}: {}", targetIp, port, ex.getMessage());
                    }
                });
            }
        } catch (Exception e) {
            log.warn("Non-fatal error stopping IoT alarm on NC clearance: {}", e.getMessage());
        }
    }

    /**
     * Background supervisor loop: while ANY Vision NC remains LOCKED (missing hole / missing thread),
     * continuously repeats the ESP32 UDP alarm/voice every `repeatIntervalSeconds` until NC closure (`CLEARED`).
     */
    @Scheduled(fixedDelay = 3000)
    public void pollAndRepeatActiveNcAlarm() {
        try {
            Optional<VisionNcEscalation> lockedOpt = escalationRepository.findFirstByStatusOrderByEscalatedAtDesc("LOCKED");
            if (lockedOpt.isEmpty()) {
                if (this.activeNcId != null) {
                    stopCurrentAudio();
                    clearActiveAlarmState();
                }
                return;
            }

            VisionNcEscalation locked = lockedOpt.get();
            VisionIotSettings s = getOrCreateSettings();
            String phrase = buildDefectVoicePhrase(locked, s.getVoiceMessageTemplate());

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
        final int targetPort = resolveUdpPort(s.getUdpPort());
        final int targetVol = s.getVolumePercent() != null ? s.getVolumePercent() : 80;
        final String soundFile = (s.getSoundFile() != null && !s.getSoundFile().isBlank())
                ? s.getSoundFile() : "emergency.raw";
        final String mode = (s.getAlarmMode() != null && VALID_ALARM_MODES.contains(s.getAlarmMode()))
                ? s.getAlarmMode() : "VOICE_WITH_FALLBACK";
        final UUID expectedNcId = esc.getId();
        final String ncCode = esc.getNcCode();

        alarmExecutor.submit(() -> {
            try {
                if (this.activeNcId == null || !this.activeNcId.equals(expectedNcId)) {
                    return;
                }
                if (this.silencedNcId != null && this.silencedNcId.equals(expectedNcId)) {
                    return;
                }

                int beat = this.repeatCount.incrementAndGet();

                // Ensure ESP32 speaker volume is set properly on Beat #1 (best-effort HTTP /vol)
                if (beat == 1) {
                    try {
                        setDeviceVolume(targetIp, targetVol);
                    } catch (Exception ignored) {
                    }
                }

                dispatchBeatAudio(targetIp, targetPort, soundFile, mode, phrase, beat, ncCode);
                this.lastFiredAt = OffsetDateTime.now();
                this.lastDispatchEpochMs = System.currentTimeMillis();
                this.lastError = null;
            } catch (Exception ex) {
                this.lastError = ex.getMessage();
                this.lastDispatchEpochMs = System.currentTimeMillis();
                log.warn("IoT NC alarm dispatch failed for {} ({}:{}): {}", ncCode, targetIp, targetPort, ex.getMessage());
            } finally {
                dispatchInFlight.set(false);
            }
        });
    }

    private void dispatchBeatAudio(
            String targetIp,
            int targetPort,
            String soundFile,
            String mode,
            String phrase,
            int beat,
            String ncCode
    ) {
        if ("SIREN_ONLY".equals(mode)) {
            triggerDevice(targetIp, targetPort, soundFile);
            this.lastAction = "UDP Siren #" + beat + " (" + soundFile + ") for " + ncCode;
            return;
        }

        if ("ALTERNATE_SIREN_VOICE".equals(mode) && (beat % 2 == 1)) {
            triggerDevice(targetIp, targetPort, soundFile);
            this.lastAction = "UDP Siren #" + beat + " (alternate) for " + ncCode;
            return;
        }

        // VOICE_WITH_FALLBACK or even beat of ALTERNATE_SIREN_VOICE
        try {
            speakToDevice(targetIp, targetPort, phrase);
            this.lastAction = "UDP Voice #" + beat + ": \"" + phrase + "\" (" + ncCode + ")";
        } catch (Exception ttsErr) {
            log.warn("Voice TTS failed for {} ({}). Falling back to synthesized UDP siren.", ncCode, ttsErr.getMessage());
            triggerDevice(targetIp, targetPort, soundFile);
            this.lastAction = "UDP Siren fallback #" + beat + " (" + soundFile + ") for " + ncCode;
        }
    }

    /**
     * Builds a clear spoken announcement for missing thread, missing micro-hole, or combined defects.
     * With uncompressed 44.1 kHz UDP streaming, full natural sentences play cleanly with zero length cutoff.
     */
    public String buildDefectVoicePhrase(VisionNcEscalation esc, String template) {
        String combined = ((esc.getMissingOperationName() != null ? esc.getMissingOperationName() : "") + " " +
                (esc.getDefectType() != null ? esc.getDefectType() : "") + " " +
                (esc.getAiClass() != null ? esc.getAiClass() : "")).toLowerCase(Locale.ROOT);

        boolean missingThread = combined.contains("thread") || combined.contains("m6");
        boolean missingHole = combined.contains("hole") || combined.contains("holset") || combined.contains("micro");

        String defectLabel;
        if (missingThread && missingHole) {
            defectLabel = "Missing M6 thread and micro hole.";
        } else if (missingThread) {
            defectLabel = "Missing M6 thread.";
        } else if (missingHole) {
            defectLabel = "Missing micro hole.";
        } else {
            defectLabel = "Quality defect detected.";
        }

        String tmpl = (template == null || template.isBlank()) ? "Attention! Line stop. {defect}" : template.trim();
        if (tmpl.contains("{defect}")) {
            return tmpl.replace("{defect}", defectLabel);
        }
        return tmpl;
    }

    public Map<String, Object> silenceActiveAlarm() {
        stopCurrentAudio();
        Optional<VisionNcEscalation> lockedOpt = escalationRepository.findFirstByStatusOrderByEscalatedAtDesc("LOCKED");
        if (lockedOpt.isPresent()) {
            this.silencedNcId = lockedOpt.get().getId();
            this.lastAction = "Manually silenced for " + lockedOpt.get().getNcCode() + " (NC still LOCKED)";
        }
        return getRuntimeStatus();
    }

    public Map<String, Object> resumeActiveAlarm() {
        this.silencedNcId = null;
        this.lastDispatchEpochMs = 0L;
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
        out.put("udpPort", s.getUdpPort() != null ? s.getUdpPort() : DEFAULT_UDP_PORT);
        out.put("volumePercent", s.getVolumePercent() != null ? s.getVolumePercent() : 80);
        out.put("alarmMode", s.getAlarmMode());
        out.put("repeatIntervalSeconds", s.getRepeatIntervalSeconds());
        out.put("hasActiveNc", hasActiveNc);
        out.put("ringing", ringing);
        out.put("silenced", silenced);
        out.put("activeNcId", locked != null ? locked.getId() : null);
        out.put("activeNcCode", locked != null ? locked.getNcCode() : null);
        out.put("activePartId", locked != null ? (locked.getDataMatrix() != null ? locked.getDataMatrix() : locked.getPartId()) : null);
        out.put("activeDefect", locked != null ? locked.getMissingOperationName() : null);
        out.put("activeSpokenPhrase", locked != null ? buildDefectVoicePhrase(locked, s.getVoiceMessageTemplate()) : null);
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
