package com.mes.factory.service;

import com.mes.factory.entity.postgres.Factory;
import com.mes.factory.entity.postgres.ReportConfiguration;
import com.mes.factory.entity.postgres.User;
import com.mes.factory.entity.postgres.UserRole;
import com.mes.factory.entity.postgres.VisionSystemSetup;
import com.mes.factory.repository.postgres.FactoryRepository;
import com.mes.factory.repository.postgres.ReportConfigurationRepository;
import com.mes.factory.repository.postgres.UserRepository;
import com.mes.factory.repository.postgres.VisionSystemSetupRepository;
import com.mes.factory.security.MasterAuthorityVault;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.util.*;

@Service
public class VisionSetupService {

    private static final short SINGLETON_ID = 1;
    private static final String DEFAULT_REPORT_CONFIG_ID = "default-config";
    private static final DateTimeFormatter ISSUE_DATE_FMT = DateTimeFormatter.ofPattern("dd.MM.yyyy");

    private final VisionSystemSetupRepository setupRepository;
    private final UserRepository userRepository;
    private final FactoryRepository factoryRepository;
    private final ReportConfigurationRepository reportConfigRepository;
    private final PasswordEncoder passwordEncoder;
    private final MasterAuthorityVault masterAuthorityVault;

    public VisionSetupService(
            VisionSystemSetupRepository setupRepository,
            UserRepository userRepository,
            FactoryRepository factoryRepository,
            ReportConfigurationRepository reportConfigRepository,
            PasswordEncoder passwordEncoder,
            MasterAuthorityVault masterAuthorityVault
    ) {
        this.setupRepository = setupRepository;
        this.userRepository = userRepository;
        this.factoryRepository = factoryRepository;
        this.reportConfigRepository = reportConfigRepository;
        this.passwordEncoder = passwordEncoder;
        this.masterAuthorityVault = masterAuthorityVault;
    }

    private VisionSystemSetup getOrCreateSetupRow() {
        return setupRepository.findById(SINGLETON_ID)
                .orElseGet(() -> setupRepository.save(VisionSystemSetup.builder()
                        .id(SINGLETON_ID)
                        .setupCompleted(false)
                        .build()));
    }

    public Map<String, Object> getSetupStatus() {
        VisionSystemSetup setup = getOrCreateSetupRow();
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("setupCompleted", Boolean.TRUE.equals(setup.getSetupCompleted()));
        out.put("companyName", setup.getCompanyName() != null ? setup.getCompanyName() : "");
        out.put("plantName", setup.getPlantName() != null ? setup.getPlantName() : "");
        out.put("plantAddress", setup.getPlantAddress() != null ? setup.getPlantAddress() : "");
        out.put("contactEmail", setup.getContactEmail() != null ? setup.getContactEmail() : "");
        out.put("contactPhone", setup.getContactPhone() != null ? setup.getContactPhone() : "");
        out.put("qmsDocNo", setup.getQmsDocNo() != null ? setup.getQmsDocNo() : "");
        out.put("logoBase64", setup.getLogoBase64() != null ? setup.getLogoBase64() : "");
        out.put("completedAt", setup.getCompletedAt());
        out.put("completedBy", setup.getCompletedBy());
        return out;
    }

    @Transactional
    @SuppressWarnings("unchecked")
    public Map<String, Object> completeSetup(Map<String, Object> payload) {
        VisionSystemSetup setup = getOrCreateSetupRow();
        if (Boolean.TRUE.equals(setup.getSetupCompleted())) {
            throw new IllegalStateException("Initial customer setup is already completed and locked.");
        }
        if (payload == null) {
            throw new IllegalArgumentException("Setup payload is required.");
        }

        // 1. Customer & Plant Details
        Map<String, Object> customer = payload.get("customer") instanceof Map
                ? (Map<String, Object>) payload.get("customer")
                : payload;

        String companyName = str(customer.get("companyName"));
        String plantName = str(customer.get("plantName"));
        String plantAddress = str(customer.get("plantAddress"));
        String contactEmail = str(customer.get("contactEmail"));
        String contactPhone = str(customer.get("contactPhone"));
        String qmsDocNo = str(customer.get("qmsDocNo"));
        String logoBase64 = str(customer.get("logoBase64"));

        if (companyName.isEmpty()) {
            throw new IllegalArgumentException("Customer / Company Name is required.");
        }

        // Sync primary Factory entity
        Factory factory = factoryRepository.findAll().stream().findFirst().orElseGet(() ->
                factoryRepository.save(Factory.builder()
                        .name(companyName)
                        .code("AQS-PLANT-01")
                        .address(plantAddress)
                        .timezone("Asia/Kolkata")
                        .isActive(true)
                        .build())
        );
        factory.setName(plantName.isEmpty() ? companyName : companyName + " - " + plantName);
        if (!plantAddress.isEmpty()) {
            factory.setAddress(plantAddress);
        }
        factory = factoryRepository.save(factory);

        // 2. Primary System Administrator Account
        Map<String, Object> adminMap = payload.get("admin") instanceof Map
                ? (Map<String, Object>) payload.get("admin")
                : null;
        if (adminMap == null) {
            throw new IllegalArgumentException("System Administrator details are required.");
        }

        String adminUsername = str(adminMap.get("username")).toLowerCase(Locale.ROOT);
        String adminFullName = str(adminMap.get("fullName"));
        String adminEmail = str(adminMap.get("email"));
        String adminPhone = str(adminMap.get("phone"));
        String adminPassword = str(adminMap.get("password"));
        String adminPin = str(adminMap.get("authorityPin"));
        String adminNfc = str(adminMap.get("nfcUid"));

        if (adminUsername.isEmpty() || adminUsername.length() < 3) {
            throw new IllegalArgumentException("Administrator username must be at least 3 characters.");
        }
        if (adminFullName.isEmpty()) {
            throw new IllegalArgumentException("Administrator full name is required.");
        }
        if (adminEmail.isEmpty() || !adminEmail.contains("@")) {
            throw new IllegalArgumentException("A valid Administrator email address is required.");
        }
        if (adminPassword.length() < 8) {
            throw new IllegalArgumentException("Administrator password must be at least 8 characters.");
        }
        if (!adminPassword.matches("^[\\x21-\\x7E]+$")) {
            throw new IllegalArgumentException("Administrator password must contain only letters, numbers, and standard symbols (no spaces or emojis).");
        }
        if (!contactPhone.isEmpty() && !contactPhone.matches("^\\d{10}$")) {
            throw new IllegalArgumentException("Customer contact phone must be exactly 10 digits.");
        }
        if (!adminPhone.isEmpty() && !adminPhone.matches("^\\d{10}$")) {
            throw new IllegalArgumentException("Administrator phone must be exactly 10 digits.");
        }
        if (!adminNfc.isEmpty() && masterAuthorityVault.isReservedMasterCard(adminNfc)) {
            throw new IllegalArgumentException("This RFID card is reserved for AQS system authority.");
        }

        // Replace default 'admin' account if present so default credentials (Admin@123) can never be used
        User adminUser = userRepository.findByUsername(adminUsername)
                .or(() -> userRepository.findByUsername("admin"))
                .orElseGet(User::new);

        if (!adminUsername.equalsIgnoreCase(adminUser.getUsername()) && userRepository.existsByUsername(adminUsername)) {
            throw new IllegalArgumentException("Administrator username '" + adminUsername + "' is already taken.");
        }

        adminUser.setFactory(factory);
        adminUser.setUsername(adminUsername);
        adminUser.setFullName(adminFullName);
        adminUser.setEmail(adminEmail);
        adminUser.setPhone(adminPhone.isEmpty() ? null : adminPhone);
        adminUser.setPasswordHash(passwordEncoder.encode(adminPassword));
        if (!adminPin.isEmpty()) {
            adminUser.setAuthorityPin(passwordEncoder.encode(adminPin));
        }
        if (!adminNfc.isEmpty()) {
            adminUser.setNfcUid(adminNfc);
        }
        adminUser.setRole(UserRole.ADMIN);
        adminUser.setDepartment("System Administration");
        adminUser.setIsActive(true);
        adminUser.setCanManageUsers(true);
        adminUser.setIsSuperAdmin(User.isDesignatedSuperAdmin(adminUsername));
        userRepository.save(adminUser);

        // 3. Initial Team / Employees (optional list)
        List<Map<String, Object>> createdEmployees = new ArrayList<>();
        Object empObj = payload.get("employees");
        if (empObj instanceof List<?> empList) {
            Set<String> seenUsernames = new HashSet<>();
            seenUsernames.add(adminUsername);

            int rowIndex = 0;
            for (Object item : empList) {
                rowIndex++;
                if (!(item instanceof Map<?, ?> rawMap)) continue;
                Map<String, Object> emp = (Map<String, Object>) rawMap;

                String empUsername = str(emp.get("username")).toLowerCase(Locale.ROOT);
                String empFullName = str(emp.get("fullName"));
                String empEmail = str(emp.get("email"));
                String empPassword = str(emp.get("password"));
                String empRoleStr = str(emp.get("role")).toUpperCase(Locale.ROOT);
                String empNfc = str(emp.get("nfcUid"));
                String empPin = str(emp.get("authorityPin"));
                String empCode = str(emp.get("employeeCode"));

                // Skip completely blank rows
                if (empUsername.isEmpty() && empFullName.isEmpty() && empEmail.isEmpty()) {
                    continue;
                }
                if (empUsername.isEmpty() || empFullName.isEmpty()) {
                    throw new IllegalArgumentException("Employee row " + rowIndex + ": Full Name and Username are required.");
                }
                if (empPassword.length() < 6) {
                    throw new IllegalArgumentException("Employee '" + empUsername + "': Password must be at least 6 characters.");
                }
                if (!empPassword.matches("^[\\x21-\\x7E]+$")) {
                    throw new IllegalArgumentException("Employee '" + empUsername + "': Password must contain only letters, numbers, and standard symbols (no spaces or emojis).");
                }
                if (!seenUsernames.add(empUsername) || userRepository.existsByUsername(empUsername)) {
                    throw new IllegalArgumentException("Duplicate employee username: '" + empUsername + "'.");
                }

                UserRole role;
                try {
                    role = empRoleStr.isEmpty() ? UserRole.WORKER : UserRole.valueOf(empRoleStr);
                } catch (IllegalArgumentException ex) {
                    role = UserRole.WORKER;
                }

                boolean empIsSuperAdmin = User.isDesignatedSuperAdmin(empUsername);
                UserRole effectiveRole = empIsSuperAdmin ? UserRole.ADMIN : role;

                User newEmp = User.builder()
                        .factory(factory)
                        .username(empUsername)
                        .fullName(empFullName)
                        .email(empEmail.isEmpty() ? null : empEmail)
                        .employeeCode(empCode.isEmpty() ? null : empCode)
                        .nfcUid(empNfc.isEmpty() ? null : empNfc)
                        .passwordHash(passwordEncoder.encode(empPassword))
                        .authorityPin(empPin.isEmpty() ? null : passwordEncoder.encode(empPin))
                        .role(effectiveRole)
                        .isActive(true)
                        .canManageUsers(empIsSuperAdmin || effectiveRole == UserRole.ADMIN)
                        .isSuperAdmin(empIsSuperAdmin)
                        .build();
                userRepository.save(newEmp);

                Map<String, Object> empSummary = new LinkedHashMap<>();
                empSummary.put("username", newEmp.getUsername());
                empSummary.put("fullName", newEmp.getFullName());
                empSummary.put("email", newEmp.getEmail());
                empSummary.put("role", newEmp.getRole().name());
                createdEmployees.add(empSummary);
            }
        }

        // 4. Lock setup wizard permanently
        setup.setCompanyName(companyName);
        setup.setPlantName(plantName.isEmpty() ? null : plantName);
        setup.setPlantAddress(plantAddress.isEmpty() ? null : plantAddress);
        setup.setContactEmail(contactEmail.isEmpty() ? adminEmail : contactEmail);
        setup.setContactPhone(contactPhone.isEmpty() ? null : contactPhone);
        setup.setQmsDocNo(qmsDocNo.isEmpty() ? null : qmsDocNo);
        setup.setLogoBase64(logoBase64.isEmpty() ? null : logoBase64);
        setup.setSetupCompleted(true);
        setup.setCompletedAt(OffsetDateTime.now());
        setup.setCompletedBy(adminUsername);
        setupRepository.save(setup);

        // 5. Sync Global Report Layout & Company Profile (Settings page)
        syncReportConfiguration(setup);

        Map<String, Object> response = new LinkedHashMap<>();
        response.put("setupCompleted", true);
        response.put("companyName", setup.getCompanyName());
        response.put("plantName", setup.getPlantName());
        response.put("adminUsername", adminUser.getUsername());
        response.put("adminEmail", adminUser.getEmail());
        response.put("employeesCreated", createdEmployees.size());
        response.put("employees", createdEmployees);
        return response;
    }

    @Transactional
    public Map<String, Object> updateCustomerProfile(Map<String, Object> payload) {
        if (payload == null) {
            throw new IllegalArgumentException("Profile payload is required.");
        }
        VisionSystemSetup setup = getOrCreateSetupRow();
        if (payload.containsKey("companyName")) {
            String cn = str(payload.get("companyName"));
            if (!cn.isEmpty()) setup.setCompanyName(cn);
        }
        if (payload.containsKey("plantName")) setup.setPlantName(str(payload.get("plantName")));
        if (payload.containsKey("plantAddress")) setup.setPlantAddress(str(payload.get("plantAddress")));
        if (payload.containsKey("contactEmail")) setup.setContactEmail(str(payload.get("contactEmail")));
        if (payload.containsKey("contactPhone")) setup.setContactPhone(str(payload.get("contactPhone")));
        if (payload.containsKey("qmsDocNo")) setup.setQmsDocNo(str(payload.get("qmsDocNo")));
        if (payload.containsKey("logoBase64")) setup.setLogoBase64(str(payload.get("logoBase64")));
        setupRepository.save(setup);

        // Keep Factory name/address in sync
        factoryRepository.findAll().stream().findFirst().ifPresent(f -> {
            if (setup.getCompanyName() != null && !setup.getCompanyName().isBlank()) {
                String pn = setup.getPlantName();
                f.setName((pn != null && !pn.isBlank()) ? setup.getCompanyName() + " - " + pn : setup.getCompanyName());
            }
            if (setup.getPlantAddress() != null) {
                f.setAddress(setup.getPlantAddress());
            }
            factoryRepository.save(f);
        });

        syncReportConfiguration(setup);

        return getSetupStatus();
    }

    private void syncReportConfiguration(VisionSystemSetup setup) {
        String today = LocalDate.now().format(ISSUE_DATE_FMT);
        ReportConfiguration rc = reportConfigRepository.findById(DEFAULT_REPORT_CONFIG_ID)
                .orElseGet(() -> ReportConfiguration.builder()
                        .id(DEFAULT_REPORT_CONFIG_ID)
                        .revNo("00 / " + today)
                        .issueDate(today)
                        .build());

        if (setup.getCompanyName() != null && !setup.getCompanyName().isBlank()) {
            rc.setCompanyName(setup.getCompanyName());
        }
        String combinedAddress = "";
        if (setup.getPlantName() != null && !setup.getPlantName().isBlank()
                && setup.getPlantAddress() != null && !setup.getPlantAddress().isBlank()) {
            combinedAddress = setup.getPlantName() + ", " + setup.getPlantAddress();
        } else if (setup.getPlantAddress() != null && !setup.getPlantAddress().isBlank()) {
            combinedAddress = setup.getPlantAddress();
        } else if (setup.getPlantName() != null && !setup.getPlantName().isBlank()) {
            combinedAddress = setup.getPlantName();
        }
        if (!combinedAddress.isEmpty()) {
            rc.setCompanyAddress(combinedAddress);
        }
        if (setup.getLogoBase64() != null && !setup.getLogoBase64().isBlank()) {
            rc.setCustomerLogo(setup.getLogoBase64());
        }
        if (setup.getQmsDocNo() != null && !setup.getQmsDocNo().isBlank()) {
            rc.setDocNo(setup.getQmsDocNo());
        } else if (rc.getDocNo() == null || rc.getDocNo().isBlank()) {
            rc.setDocNo("QMS/F/01");
        }
        if (rc.getRevNo() == null || rc.getRevNo().isBlank()) {
            rc.setRevNo("00 / " + today);
        }
        if (rc.getIssueDate() == null || rc.getIssueDate().isBlank()) {
            rc.setIssueDate(today);
        }
        rc.setUpdatedAt(LocalDateTime.now());
        reportConfigRepository.save(rc);
    }

    private String str(Object val) {
        return val == null ? "" : String.valueOf(val).trim();
    }
}
