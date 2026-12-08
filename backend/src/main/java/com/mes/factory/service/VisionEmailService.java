package com.mes.factory.service;

import com.mes.factory.entity.postgres.VisionEmailSettings;
import com.mes.factory.entity.postgres.VisionInspectionResult;
import com.mes.factory.entity.postgres.VisionNcEscalation;
import com.mes.factory.repository.postgres.VisionEmailSettingsRepository;
import jakarta.mail.internet.InternetAddress;
import jakarta.mail.internet.MimeMessage;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.mail.javamail.JavaMailSenderImpl;
import org.springframework.mail.javamail.MimeMessageHelper;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.concurrent.CompletableFuture;

@Service
public class VisionEmailService {

    private static final Logger log = LoggerFactory.getLogger(VisionEmailService.class);
    private static final ZoneId IST = ZoneId.of("Asia/Kolkata");
    private static final DateTimeFormatter FMT = DateTimeFormatter.ofPattern("dd MMM yyyy, hh:mm:ss a 'IST'");

    private final VisionEmailSettingsRepository repository;

    public VisionEmailService(VisionEmailSettingsRepository repository) {
        this.repository = repository;
    }

    public VisionEmailSettings getOrInitSettings() {
        return repository.findAll().stream().findFirst().orElseGet(() ->
                VisionEmailSettings.builder()
                        .enabled(false)
                        .smtpHost("smtpout.secureserver.net")
                        .smtpPort(465)
                        .useSsl(true)
                        .fromName("AQS-Vision System")
                        .sendOnNcLock(true)
                        .sendOnRepeatNc(true)
                        .sendOnNcCleared(false)
                        .build()
        );
    }

    public Map<String, Object> getSettingsDto() {
        VisionEmailSettings s = getOrInitSettings();
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("enabled", Boolean.TRUE.equals(s.getEnabled()));
        m.put("smtpHost", s.getSmtpHost());
        m.put("smtpPort", s.getSmtpPort());
        m.put("useSsl", Boolean.TRUE.equals(s.getUseSsl()));
        m.put("smtpUsername", s.getSmtpUsername() != null ? s.getSmtpUsername() : "");
        m.put("hasPassword", s.getSmtpPassword() != null && !s.getSmtpPassword().isBlank());
        m.put("fromEmail", s.getFromEmail() != null ? s.getFromEmail() : "");
        m.put("fromName", s.getFromName() != null ? s.getFromName() : "AQS-Vision System");
        m.put("recipientEmails", s.getRecipientEmails() != null ? s.getRecipientEmails() : "");
        m.put("sendOnNcLock", Boolean.TRUE.equals(s.getSendOnNcLock()));
        m.put("sendOnRepeatNc", Boolean.TRUE.equals(s.getSendOnRepeatNc()));
        m.put("sendOnNcCleared", Boolean.TRUE.equals(s.getSendOnNcCleared()));
        return m;
    }

    @Transactional
    public Map<String, Object> saveSettings(Map<String, Object> body) {
        VisionEmailSettings s = repository.findAll().stream().findFirst().orElseGet(VisionEmailSettings::new);
        if (body.containsKey("enabled")) s.setEnabled(Boolean.TRUE.equals(body.get("enabled")));
        if (body.get("smtpHost") != null) s.setSmtpHost(String.valueOf(body.get("smtpHost")).trim());
        if (body.get("smtpPort") != null) s.setSmtpPort(Integer.parseInt(String.valueOf(body.get("smtpPort"))));
        if (body.containsKey("useSsl")) s.setUseSsl(Boolean.TRUE.equals(body.get("useSsl")));
        if (body.get("smtpUsername") != null) s.setSmtpUsername(String.valueOf(body.get("smtpUsername")).trim());

        Object pwd = body.get("smtpPassword");
        if (pwd != null && !String.valueOf(pwd).isBlank()) {
            s.setSmtpPassword(String.valueOf(pwd).trim());
        }

        if (body.get("fromEmail") != null) s.setFromEmail(String.valueOf(body.get("fromEmail")).trim());
        if (body.get("fromName") != null && !String.valueOf(body.get("fromName")).isBlank()) {
            s.setFromName(String.valueOf(body.get("fromName")).trim());
        }
        if (body.get("recipientEmails") != null) {
            s.setRecipientEmails(String.valueOf(body.get("recipientEmails")).trim());
        }
        if (body.containsKey("sendOnNcLock")) s.setSendOnNcLock(Boolean.TRUE.equals(body.get("sendOnNcLock")));
        if (body.containsKey("sendOnRepeatNc")) s.setSendOnRepeatNc(Boolean.TRUE.equals(body.get("sendOnRepeatNc")));
        if (body.containsKey("sendOnNcCleared")) s.setSendOnNcCleared(Boolean.TRUE.equals(body.get("sendOnNcCleared")));

        repository.save(s);
        return getSettingsDto();
    }

    public void sendTestEmail(String overrideRecipient) throws Exception {
        VisionEmailSettings s = repository.findAll().stream().findFirst()
                .orElseThrow(() -> new IllegalStateException("Save your GoDaddy SMTP settings first before testing."));
        List<String> recipients = parseRecipients(
                (overrideRecipient != null && !overrideRecipient.isBlank()) ? overrideRecipient : s.getRecipientEmails()
        );
        if (recipients.isEmpty()) {
            throw new IllegalArgumentException("Enter at least one recipient email address.");
        }
        String html = buildEmailShell(
                "TEST ESCALATION EMAIL · AQS-VISION SYSTEM",
                "#3A6B4A",
                "GoDaddy SMTP Configuration Verified",
                "<p style='margin:0 0 12px;color:#4A4540;'>Your <strong>AQS-Vision System</strong> email escalation channel is active and ready to notify Higher Authority on Hard NC Line-Stops and Repeat-NC detections.</p>" +
                "<table style='width:100%;border-collapse:collapse;font-size:13px;'>" +
                row("SMTP Server", s.getSmtpHost() + ":" + s.getSmtpPort() + (Boolean.TRUE.equals(s.getUseSsl()) ? " (SSL)" : " (STARTTLS)")) +
                row("Sender Account", s.getSmtpUsername()) +
                row("Recipients", String.join(", ", recipients)) +
                "</table>"
        );
        sendHtmlNow(s, recipients, "[AQS-Vision] Test Email — GoDaddy SMTP Connected", html);
    }

    public void sendNcEscalationAsync(VisionNcEscalation esc, boolean isRepeat) {
        VisionEmailSettings s = getOrInitSettings();
        if (!Boolean.TRUE.equals(s.getEnabled())) {
            log.warn("NC escalation email skipped for {}: email alerts are disabled (enabled=false) in Settings.", esc.getNcCode());
            return;
        }
        if (!Boolean.TRUE.equals(s.getSendOnNcLock())) {
            log.warn("NC escalation email skipped for {}: sendOnNcLock=false in Settings.", esc.getNcCode());
            return;
        }
        List<String> recipients = parseRecipients(s.getRecipientEmails());
        if (recipients.isEmpty()) {
            log.warn("NC escalation email skipped for {}: no recipientEmails configured.", esc.getNcCode());
            return;
        }

        String subject = (isRepeat ? "[REPEAT-NC STOP] " : "[LINE-STOP NC] ")
                + esc.getNcCode() + " — " + esc.getMissingOperationName() + " (" + esc.getDataMatrix() + ")";
        String when = esc.getEscalatedAt() != null ? esc.getEscalatedAt().atZoneSameInstant(IST).format(FMT) : "Now";
        String body = "<p style='margin:0 0 14px;color:#4A4540;'>Inspection has been <strong>HARD-LOCKED</strong> pending Higher Authority clearance.</p>" +
                "<table style='width:100%;border-collapse:collapse;font-size:13px;'>" +
                row("NC Code", esc.getNcCode()) +
                row("Data Matrix Serial", esc.getDataMatrix()) +
                row("Missing Operation", esc.getMissingOperationName()) +
                row("AI Detection", (esc.getAiClass() != null ? esc.getAiClass() : "DEFECT")
                        + (esc.getAiConfidence() != null ? " (" + Math.round(esc.getAiConfidence() * 100) + "%)" : "")) +
                row("Operator & Shift", (esc.getOperatorName() != null ? esc.getOperatorName() : "Unassigned")
                        + " · " + (esc.getShiftName() != null ? esc.getShiftName() : "-")) +
                row("Station", esc.getStationName() != null ? esc.getStationName() : "STATION-1") +
                row("Escalated At", when) +
                "</table>";

        String html = buildEmailShell("HARD NC LINE-STOP ESCALATION", "#8B3A3A", esc.getNcCode() + " — " + esc.getMissingOperationName(), body);
        CompletableFuture.runAsync(() -> {
            try {
                sendHtmlNow(s, recipients, subject, html);
            } catch (Exception e) {
                log.error("Failed to send NC escalation email for {}: {}", esc.getNcCode(), e.getMessage(), e);
            }
        });
    }

    public void sendRepeatNcReturnAsync(VisionInspectionResult res, String priorNcCode) {
        VisionEmailSettings s = getOrInitSettings();
        if (!Boolean.TRUE.equals(s.getEnabled()) || !Boolean.TRUE.equals(s.getSendOnRepeatNc())) {
            log.info("Repeat-NC email skipped (enabled={}, sendOnRepeatNc={}).", s.getEnabled(), s.getSendOnRepeatNc());
            return;
        }
        List<String> recipients = parseRecipients(s.getRecipientEmails());
        if (recipients.isEmpty()) {
            log.warn("Repeat-NC email skipped: no recipientEmails configured.");
            return;
        }

        String subject = "[REPEAT-NC REWORK SCAN] " + res.getDataMatrix() + " — " + res.getOverallResult();
        String body = "<table style='width:100%;border-collapse:collapse;font-size:13px;'>" +
                row("Data Matrix Serial", res.getDataMatrix()) +
                row("Prior NC Code", priorNcCode) +
                row("Scan Attempt", "#" + res.getScanAttempt()) +
                row("Re-Inspection Result", res.getOverallResult()) +
                row("Operator & Shift", res.getOperatorName() + " · " + res.getShiftName()) +
                "</table>";
        String html = buildEmailShell("REPEAT-NC REWORK PART LOGGED", "#8B6914", res.getDataMatrix() + " — " + res.getOverallResult(), body);
        CompletableFuture.runAsync(() -> {
            try {
                sendHtmlNow(s, recipients, subject, html);
            } catch (Exception e) {
                log.error("Failed to send Repeat-NC email: {}", e.getMessage());
            }
        });
    }

    public void sendNcClearedAsync(VisionNcEscalation esc) {
        VisionEmailSettings s = getOrInitSettings();
        if (!Boolean.TRUE.equals(s.getEnabled()) || !Boolean.TRUE.equals(s.getSendOnNcCleared())) return;
        List<String> recipients = parseRecipients(s.getRecipientEmails());
        if (recipients.isEmpty()) return;

        String subject = "[NC CLEARED] " + esc.getNcCode() + " (" + esc.getDisposition() + ") — Line Resumed";
        String body = "<table style='width:100%;border-collapse:collapse;font-size:13px;'>" +
                row("NC Code", esc.getNcCode()) +
                row("Data Matrix Serial", esc.getDataMatrix()) +
                row("Disposition", esc.getDisposition()) +
                row("Cleared By", esc.getClearedByName() + " (" + esc.getClearedByRole() + ")") +
                row("Remarks", esc.getClearanceRemarks()) +
                "</table>";
        String html = buildEmailShell("NC LOCK CLEARED · LINE RESUMED", "#3A6B4A", esc.getNcCode() + " — " + esc.getDisposition(), body);
        CompletableFuture.runAsync(() -> {
            try {
                sendHtmlNow(s, recipients, subject, html);
            } catch (Exception e) {
                log.error("Failed to send NC cleared email: {}", e.getMessage());
            }
        });
    }

    private void sendHtmlNow(VisionEmailSettings s, List<String> recipients, String subject, String html) throws Exception {
        if (s.getSmtpHost() == null || s.getSmtpHost().isBlank()
                || s.getSmtpUsername() == null || s.getSmtpUsername().isBlank()
                || s.getSmtpPassword() == null || s.getSmtpPassword().isBlank()) {
            throw new IllegalStateException("SMTP Host, Username, and Password are required.");
        }

        JavaMailSenderImpl sender = new JavaMailSenderImpl();
        sender.setHost(s.getSmtpHost());
        sender.setPort(s.getSmtpPort() != null ? s.getSmtpPort() : 465);
        sender.setUsername(s.getSmtpUsername());
        sender.setPassword(s.getSmtpPassword());

        Properties props = sender.getJavaMailProperties();
        props.put("mail.transport.protocol", "smtp");
        props.put("mail.smtp.auth", "true");
        props.put("mail.smtp.connectiontimeout", "8000");
        props.put("mail.smtp.timeout", "8000");
        props.put("mail.smtp.writetimeout", "8000");

        if (Boolean.TRUE.equals(s.getUseSsl()) || Integer.valueOf(465).equals(s.getSmtpPort())) {
            props.put("mail.smtp.ssl.enable", "true");
            props.put("mail.smtp.starttls.enable", "false");
        } else {
            props.put("mail.smtp.ssl.enable", "false");
            props.put("mail.smtp.starttls.enable", "true");
        }

        MimeMessage message = sender.createMimeMessage();
        MimeMessageHelper helper = new MimeMessageHelper(message, true, "UTF-8");
        String fromAddr = (s.getFromEmail() != null && !s.getFromEmail().isBlank()) ? s.getFromEmail() : s.getSmtpUsername();
        String fromName = (s.getFromName() != null && !s.getFromName().isBlank()) ? s.getFromName() : "AQS-Vision System";
        helper.setFrom(new InternetAddress(fromAddr, fromName));
        helper.setTo(recipients.toArray(new String[0]));
        helper.setSubject(subject);
        helper.setText(html, true);

        sender.send(message);
        log.info("Sent AQS-Vision email '{}' to {}", subject, recipients);
    }

    private List<String> parseRecipients(String raw) {
        if (raw == null || raw.isBlank()) return Collections.emptyList();
        List<String> list = new ArrayList<>();
        for (String part : raw.split("[,;\\n]")) {
            String clean = part.trim();
            if (!clean.isEmpty() && clean.contains("@")) list.add(clean);
        }
        return list;
    }

    private String row(String label, String val) {
        String safeVal = (val != null && !val.isBlank()) ? val : "-";
        return "<tr><td style='padding:10px 0;border-bottom:1px solid #E8E2D9;'>" +
                "<div style='font-size:11px;line-height:1.3;text-transform:uppercase;letter-spacing:0.06em;color:#8C857D;margin-bottom:3px;'>" + label + "</div>" +
                "<div style='font-size:14px;line-height:1.4;color:#1C1A18;font-weight:600;word-break:break-word;overflow-wrap:anywhere;'>" + safeVal + "</div>" +
                "</td></tr>";
    }

    private String buildEmailShell(String eyebrow, String accent, String title, String innerHtml) {
        return "<!DOCTYPE html><html><head>" +
                "<meta charset='UTF-8'>" +
                "<meta name='viewport' content='width=device-width,initial-scale=1.0'>" +
                "</head><body style='margin:0;padding:0;background:#FAF8F5;-webkit-text-size-adjust:100%;'>" +
                "<table role='presentation' width='100%' cellpadding='0' cellspacing='0' style='background:#FAF8F5;width:100%;'>" +
                "<tr><td align='center' style='padding:12px 10px;'>" +
                "<table role='presentation' width='100%' cellpadding='0' cellspacing='0' style='max-width:560px;width:100%;background:#FFFFFF;border:1px solid #E8E2D9;border-radius:12px;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif;'>" +
                "<tr><td style='background:" + accent + ";padding:16px 18px;color:#FFFFFF;'>" +
                "<div style='font-size:10px;line-height:1.3;letter-spacing:0.09em;text-transform:uppercase;opacity:0.9;'>" + eyebrow + "</div>" +
                "<div style='font-size:17px;line-height:1.35;font-weight:700;margin-top:5px;word-break:break-word;overflow-wrap:anywhere;'>" + title + "</div>" +
                "</td></tr>" +
                "<tr><td style='padding:16px 18px;font-size:14px;line-height:1.5;color:#4A4540;word-break:break-word;overflow-wrap:anywhere;'>" +
                innerHtml +
                "</td></tr>" +
                "<tr><td style='padding:12px 18px;background:#F5F2ED;border-top:1px solid #E8E2D9;font-size:11px;line-height:1.4;color:#8C857D;'>" +
                "AQS-Vision System &middot; Automated Quality Escalation" +
                "</td></tr>" +
                "</table>" +
                "</td></tr></table>" +
                "</body></html>";
    }
}
