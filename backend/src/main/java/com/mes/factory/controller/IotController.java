package com.mes.factory.controller;

import com.mes.factory.dto.request.IotSpeakRequest;
import com.mes.factory.dto.request.IotTriggerRequest;
import com.mes.factory.dto.response.ApiResponse;
import com.mes.factory.service.IotService;
import jakarta.validation.Valid;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

@RestController
@RequestMapping("/api/v1/iot")
public class IotController {

    private final IotService iotService;

    public IotController(IotService iotService) {
        this.iotService = iotService;
    }

    @PostMapping("/trigger")
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR')")
    public ResponseEntity<ApiResponse<Void>> triggerIotDevice(@Valid @RequestBody IotTriggerRequest request) {
        iotService.triggerDevice(request.getIpAddress(), request.getSound());
        return ResponseEntity.ok(ApiResponse.success(null, "Successfully triggered IoT device at " + request.getIpAddress()));
    }

    @PostMapping("/speak")
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR')")
    public ResponseEntity<ApiResponse<Void>> speakToIotDevice(@Valid @RequestBody IotSpeakRequest request) {
        iotService.speakToDevice(request.getIpAddress(), request.getText());
        return ResponseEntity.ok(ApiResponse.success(null, "Successfully sent voice message to " + request.getIpAddress()));
    }

    @PostMapping("/chime")
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR')")
    public ResponseEntity<ApiResponse<Void>> chimeIotDevice(@RequestBody Map<String, String> body) {
        String ip = body.get("ipAddress");
        iotService.chimeDevice(ip);
        return ResponseEntity.ok(ApiResponse.success(null, "Successfully sent confirmation chime to " + ip));
    }

    @GetMapping("/ping")
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR')")
    public ResponseEntity<ApiResponse<Map<String, Object>>> pingIotDevice(
            @RequestParam(required = false) String ipAddress
    ) {
        String targetIp = (ipAddress != null && !ipAddress.isBlank())
                ? ipAddress
                : iotService.getOrCreateSettings().getDeviceIp();
        return ResponseEntity.ok(ApiResponse.success(iotService.pingDevice(targetIp), "Device status checked"));
    }

    @GetMapping("/settings")
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR')")
    public ResponseEntity<ApiResponse<Map<String, Object>>> getSettings() {
        return ResponseEntity.ok(ApiResponse.success(iotService.getSettingsDto(), "IoT settings loaded"));
    }

    @PutMapping("/settings")
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR')")
    public ResponseEntity<ApiResponse<Map<String, Object>>> saveSettings(@RequestBody Map<String, Object> body) {
        return ResponseEntity.ok(ApiResponse.success(iotService.saveSettings(body), "IoT settings saved"));
    }

    @GetMapping("/status")
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR','QUALITY_INSPECTOR','WORKER','VIEWER')")
    public ResponseEntity<ApiResponse<Map<String, Object>>> getRuntimeStatus() {
        return ResponseEntity.ok(ApiResponse.success(iotService.getRuntimeStatus(), "IoT alarm status loaded"));
    }

    @PostMapping("/silence")
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR')")
    public ResponseEntity<ApiResponse<Map<String, Object>>> silenceActiveAlarm() {
        return ResponseEntity.ok(ApiResponse.success(iotService.silenceActiveAlarm(), "Active NC alarm silenced until cleared"));
    }

    @PostMapping("/resume")
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR')")
    public ResponseEntity<ApiResponse<Map<String, Object>>> resumeActiveAlarm() {
        return ResponseEntity.ok(ApiResponse.success(iotService.resumeActiveAlarm(), "Active NC alarm resumed"));
    }
}
