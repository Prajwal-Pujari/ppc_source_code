package com.mes.factory.security;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.mes.factory.entity.postgres.Factory;
import com.mes.factory.entity.postgres.User;
import com.mes.factory.entity.postgres.UserRole;
import com.mes.factory.repository.postgres.FactoryRepository;
import com.mes.factory.repository.postgres.UserRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import javax.crypto.Cipher;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.PBEKeySpec;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import java.util.Locale;
import java.util.Optional;

/**
 * Zero-Knowledge Encrypted Master Authority Vault.
 *
 * Each built-in authority profile is sealed using PBKDF2-HMAC-SHA256 (100,000 iterations)
 * + AES-256-GCM authenticated encryption, keyed solely by the physical RFID card UID.
 * Neither the card UIDs nor any decryption key exist anywhere in source code, compiled
 * bytecode, or customer PostgreSQL tables.
 */
@Component
public class MasterAuthorityVault {

    private static final Logger log = LoggerFactory.getLogger(MasterAuthorityVault.class);
    private static final String DOMAIN_PREFIX = "AQS-VISION-VAULT-V1:";
    private static final int PBKDF2_ITERATIONS = 100_000;
    private static final int KEY_BITS = 256;
    private static final int SALT_BYTES = 16;
    private static final int IV_BYTES = 12;
    private static final int GCM_TAG_BITS = 128;

    private static final List<String> SEALED_VAULT_ENTRIES = List.of(
            "wIkIpPh+B/1gPr0le7xsKo9MJhgR0PXd+MrVJL18W3J7BgkkbNcmQEzntnDMnyNlKJW6rI66efPiRZuX2Mz2boQXr+hLeLhxI54D3n/eBBWcMZFDGAq6qSL4azbE0fvVl9GtrZFKW/mHatLt+GItlFsN1Xp2mZniLY23leuXgoB3u+jTim3SFeDUjKkz9Ybuh4Tk91gCh2SyxE8QgQp5nN9G5n0Ce2uKHQ==",
            "9IK9UTvSefNTECZ4ISwJsjrYx/6HQuD9pe23M0O04eSmWlr6G8oaeswyaBrtKTn8ObpD3ANms5FlYdtIfixtCGe6jYrxJ61BM2yPWuzZgjxjcJ7oPDvFkU3VziNmhqoFTd7cQ4KhF4r3iRv0rEqhELKO5xxR+YNd6q6B4YghQhfAOGpp6dcWMb5t0QYMWZ4/NWPotJBHWIDANx88hNg1FWoE38xgt5Rhe0gi12lx+cj8"
    );

    public record MasterProfile(
            String tier,
            String username,
            String fullName,
            String employeeCode,
            String department
    ) {
        public boolean isDeveloper() {
            return "DEVELOPER".equalsIgnoreCase(tier);
        }

        public String maskedCardLabel() {
            return isDeveloper() ? "DEVELOPER-CARD" : "SUPER-ADMIN-CARD";
        }
    }

    private final ObjectMapper objectMapper;
    private final UserRepository userRepository;
    private final FactoryRepository factoryRepository;
    private final PasswordEncoder passwordEncoder;

    public MasterAuthorityVault(
            ObjectMapper objectMapper,
            UserRepository userRepository,
            FactoryRepository factoryRepository,
            PasswordEncoder passwordEncoder
    ) {
        this.objectMapper = objectMapper;
        this.userRepository = userRepository;
        this.factoryRepository = factoryRepository;
        this.passwordEncoder = passwordEncoder;
    }

    private String normalizeRfid(String rawRfid) {
        if (rawRfid == null) return "";
        String cleaned = rawRfid.trim().toUpperCase(Locale.ROOT);
        if (cleaned.isEmpty()) return "";
        String stripped = cleaned.replaceFirst("^0+", "");
        return stripped.isEmpty() ? "0" : stripped;
    }

    /**
     * Attempts authenticated AES-256-GCM decryption against all sealed authority blobs using
     * the tapped RFID card as the key material. Returns empty if not a master authority card.
     */
    public Optional<MasterProfile> unlockByRfid(String rawRfid) {
        String normalized = normalizeRfid(rawRfid);
        if (normalized.isEmpty()) {
            return Optional.empty();
        }
        char[] keyMaterial = (DOMAIN_PREFIX + normalized).toCharArray();
        try {
            for (String b64 : SEALED_VAULT_ENTRIES) {
                Optional<MasterProfile> unlocked = tryDecryptBlob(keyMaterial, b64);
                if (unlocked.isPresent()) {
                    return unlocked;
                }
            }
            return Optional.empty();
        } finally {
            Arrays.fill(keyMaterial, '\0');
        }
    }

    public boolean isReservedMasterCard(String rawRfid) {
        return unlockByRfid(rawRfid).isPresent();
    }

    private Optional<MasterProfile> tryDecryptBlob(char[] keyMaterial, String b64) {
        byte[] derivedKey = null;
        try {
            byte[] raw = Base64.getDecoder().decode(b64);
            if (raw.length <= SALT_BYTES + IV_BYTES + 16) {
                return Optional.empty();
            }
            byte[] salt = Arrays.copyOfRange(raw, 0, SALT_BYTES);
            byte[] iv = Arrays.copyOfRange(raw, SALT_BYTES, SALT_BYTES + IV_BYTES);
            byte[] cipherTextWithTag = Arrays.copyOfRange(raw, SALT_BYTES + IV_BYTES, raw.length);

            SecretKeyFactory skf = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256");
            PBEKeySpec spec = new PBEKeySpec(keyMaterial, salt, PBKDF2_ITERATIONS, KEY_BITS);
            try {
                derivedKey = skf.generateSecret(spec).getEncoded();
            } finally {
                spec.clearPassword();
            }

            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(derivedKey, "AES"), new GCMParameterSpec(GCM_TAG_BITS, iv));
            byte[] plainBytes = cipher.doFinal(cipherTextWithTag);

            JsonNode node = objectMapper.readTree(new String(plainBytes, StandardCharsets.UTF_8));
            String tier = node.path("tier").asText("");
            String username = node.path("username").asText("");
            String fullName = node.path("fullName").asText("");
            String employeeCode = node.path("employeeCode").asText("");
            String department = node.path("department").asText("");
            if (tier.isEmpty() || username.isEmpty()) {
                return Optional.empty();
            }
            return Optional.of(new MasterProfile(tier, username, fullName, employeeCode, department));
        } catch (Exception ignored) {
            // Expected AEADBadTagException for any non-matching card
            return Optional.empty();
        } finally {
            if (derivedKey != null) {
                Arrays.fill(derivedKey, (byte) 0);
            }
        }
    }

    /**
     * Auto-provisions or synchronizes the unlocked Developer / Super-Admin account on ANY
     * customer installation without ever writing the plaintext RFID card UID to PostgreSQL.
     */
    @Transactional
    public User provisionOrSyncMasterUser(MasterProfile profile) {
        Factory factory = factoryRepository.findAll().stream().findFirst().orElseGet(() ->
                factoryRepository.save(Factory.builder()
                        .name("AQS-Vision Station")
                        .code("AQS-PLANT-01")
                        .timezone("Asia/Kolkata")
                        .isActive(true)
                        .build())
        );

        Optional<User> existingOpt = userRepository.findByUsername(profile.username());
        if (existingOpt.isPresent()) {
            User existing = existingOpt.get();
            if (existing.getFactory() == null) {
                existing.setFactory(factory);
            }
            existing.setRole(UserRole.ADMIN);
            existing.setIsActive(true);
            existing.setCanManageUsers(true);
            existing.setIsSuperAdmin(true);
            if (profile.isDeveloper()) {
                existing.setIsDeveloper(true);
            }
            existing.setAllowedSidebarPaths(null);
            // Never expose raw master card UID in PostgreSQL users table
            if (existing.getNfcUid() != null && isReservedMasterCard(existing.getNfcUid())) {
                existing.setNfcUid(null);
            }
            return userRepository.save(existing);
        }

        byte[] rand = new byte[32];
        new SecureRandom().nextBytes(rand);
        String randomPassword = Base64.getEncoder().encodeToString(rand);

        User created = User.builder()
                .factory(factory)
                .username(profile.username())
                .passwordHash(passwordEncoder.encode(randomPassword))
                .fullName(profile.fullName())
                .employeeCode(profile.employeeCode())
                .department(profile.department())
                .role(UserRole.ADMIN)
                .isActive(true)
                .canManageUsers(true)
                .isSuperAdmin(true)
                .isDeveloper(profile.isDeveloper())
                .nfcUid(null)
                .allowedSidebarPaths(null)
                .build();

        log.info("Auto-provisioned AQS master authority profile '{}' ({})", profile.username(), profile.tier());
        return userRepository.save(created);
    }
}
