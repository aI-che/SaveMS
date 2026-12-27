package com.savems.shield.data

import android.content.Context
import android.content.SharedPreferences
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.Index
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.Update
import com.savems.shield.BuildConfig
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONArray

@Entity(
    tableName = "scan_records",
    indices = [
        Index(value = ["timestampMs"]),
        Index(value = ["riskLevel"]),
        Index(value = ["channel"])
    ]
)
data class ScanRecordEntity(
    @PrimaryKey(autoGenerate = true)
    val id: Long = 0L,
    val timestampMs: Long,
    val channel: String,
    val sender: String,
    val messageText: String,
    val isKnownContact: Boolean,
    val finalScore: Int,
    val riskLevel: String, // "safe" | "suspicious" | "high"
    val action: String,    // "silent" | "popup_suspicious" | "popup_high"
    val ruleScore: Int,
    val nlpScore: Int,
    val reputationScore: Int?,
    val summaryReasonsJson: String,
    val detailedReasonsJson: String,
    val extractedDomainsJson: String,
    val extractedUrlsJson: String,
    val isOtpRequest: Boolean,
    val otpExceptionTriggered: Boolean,
    val contactOffsetApplied: Int,
    val allowlisted: Boolean,
    val markedSafeByUser: Boolean = false,
    val onDeviceLatencyMs: Float,
    val totalLatencyMs: Float,
    val reputationChecked: Boolean
) {
    fun summaryReasons(): List<String> = JsonListCodec.decode(summaryReasonsJson)
    fun detailedReasons(): List<String> = JsonListCodec.decode(detailedReasonsJson)
    fun extractedDomains(): List<String> = JsonListCodec.decode(extractedDomainsJson)
    fun extractedUrls(): List<String> = JsonListCodec.decode(extractedUrlsJson)
}

@Entity(
    tableName = "allowlist",
    indices = [Index(value = ["entryType", "value"], unique = true)]
)
data class AllowlistEntity(
    @PrimaryKey(autoGenerate = true)
    val id: Long = 0L,
    val entryType: String, // "sender" | "domain"
    val value: String,     // normalized lowercase/canonical key
    val displayLabel: String,
    val note: String = "Kullanıcı tarafından güvenli işaretlendi",
    val createdAtMs: Long = System.currentTimeMillis()
) {
    companion object {
        const val TYPE_SENDER = "sender"
        const val TYPE_DOMAIN = "domain"

        fun normalizeSender(raw: String): String {
            val trimmed = raw.trim().lowercase()
            val digitsOnly = trimmed.filter { it.isDigit() }
            return if (digitsOnly.length >= 10) {
                digitsOnly.takeLast(10)
            } else {
                trimmed.replace(Regex("\\s+"), " ")
            }
        }

        fun normalizeDomain(raw: String): String {
            return raw.trim().lowercase().removePrefix("www.").trimEnd('.')
        }
    }
}

object JsonListCodec {
    fun encode(items: List<String>): String {
        val array = JSONArray()
        items.forEach { array.put(it) }
        return array.toString()
    }

    fun decode(raw: String): List<String> {
        if (raw.isBlank()) return emptyList()
        return try {
            val array = JSONArray(raw)
            List(array.length()) { index -> array.optString(index) }
                .filter { it.isNotBlank() }
        } catch (_: Exception) {
            emptyList()
        }
    }
}

@Dao
interface ScanRecordDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insert(record: ScanRecordEntity): Long

    @Update
    suspend fun update(record: ScanRecordEntity)

    @Query("SELECT * FROM scan_records ORDER BY timestampMs DESC LIMIT :limit")
    fun observeRecent(limit: Int = 100): Flow<List<ScanRecordEntity>>

    @Query("SELECT * FROM scan_records WHERE id = :id LIMIT 1")
    suspend fun getById(id: Long): ScanRecordEntity?

    @Query(
        """
        UPDATE scan_records
        SET markedSafeByUser = 1,
            allowlisted = 1,
            riskLevel = 'safe',
            action = 'silent'
        WHERE id = :scanId
        """
    )
    suspend fun markSafeById(scanId: Long)

    @Query("SELECT COUNT(*) FROM scan_records")
    fun observeTotalCount(): Flow<Int>

    @Query("SELECT COUNT(*) FROM scan_records WHERE riskLevel = 'high' AND markedSafeByUser = 0")
    fun observeHighRiskCount(): Flow<Int>

    @Query("SELECT COUNT(*) FROM scan_records WHERE riskLevel = 'suspicious' AND markedSafeByUser = 0")
    fun observeSuspiciousCount(): Flow<Int>

    @Query("DELETE FROM scan_records")
    suspend fun clearAll()
}

@Dao
interface AllowlistDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entry: AllowlistEntity): Long

    @Query("DELETE FROM allowlist WHERE id = :entryId")
    suspend fun deleteById(entryId: Long)

    @Query("SELECT * FROM allowlist ORDER BY createdAtMs DESC")
    fun observeAll(): Flow<List<AllowlistEntity>>

    @Query("SELECT COUNT(*) FROM allowlist")
    fun observeCount(): Flow<Int>

    @Query(
        """
        SELECT EXISTS(
            SELECT 1 FROM allowlist
            WHERE entryType = 'sender' AND value = :normalizedSender
        )
        """
    )
    suspend fun isSenderAllowlisted(normalizedSender: String): Boolean

    @Query("SELECT value FROM allowlist WHERE entryType = 'domain'")
    suspend fun getAllAllowlistedDomains(): List<String>
}

@Database(
    entities = [ScanRecordEntity::class, AllowlistEntity::class],
    version = 1,
    exportSchema = false
)
abstract class LocalDatabase : RoomDatabase() {
    abstract fun scanRecordDao(): ScanRecordDao
    abstract fun allowlistDao(): AllowlistDao

    companion object {
        private const val DB_NAME = "savems_shield_local.db"

        @Volatile
        private var INSTANCE: LocalDatabase? = null

        fun getInstance(context: Context): LocalDatabase {
            return INSTANCE ?: synchronized(this) {
                INSTANCE ?: Room.databaseBuilder(
                    context.applicationContext,
                    LocalDatabase::class.java,
                    DB_NAME
                )
                    .fallbackToDestructiveMigration()
                    .build()
                    .also { INSTANCE = it }
            }
        }
    }
}

data class ProtectionSettings(
    val protectionEnabled: Boolean = true,
    val suspiciousThreshold: Int = 40,
    val highThreshold: Int = 70,
    val contactTrustOffset: Int = 18,
    val enableLiveReputation: Boolean = true,
    val autoDismissMs: Long = 7000L,
    val reputationApiBaseUrl: String = BuildConfig.REPUTATION_API_BASE_URL
)

class ProtectionPreferences(context: Context) {
    private val prefs: SharedPreferences = context.applicationContext.getSharedPreferences(
        "savems_protection_prefs",
        Context.MODE_PRIVATE
    )

    private val _settings = MutableStateFlow(loadSettings())
    val settings: StateFlow<ProtectionSettings> = _settings.asStateFlow()

    val current: ProtectionSettings
        get() = _settings.value

    private fun loadSettings(): ProtectionSettings {
        return ProtectionSettings(
            protectionEnabled = prefs.getBoolean(KEY_PROTECTION_ENABLED, true),
            suspiciousThreshold = prefs.getInt(KEY_SUSPICIOUS_THRESHOLD, 40).coerceIn(20, 65),
            highThreshold = prefs.getInt(KEY_HIGH_THRESHOLD, 70).coerceIn(55, 95),
            contactTrustOffset = prefs.getInt(KEY_CONTACT_OFFSET, 18).coerceIn(0, 35),
            enableLiveReputation = prefs.getBoolean(KEY_ENABLE_LIVE_REPUTATION, true),
            autoDismissMs = prefs.getLong(KEY_AUTO_DISMISS_MS, 7000L).coerceIn(4000L, 15000L),
            reputationApiBaseUrl = prefs.getString(
                KEY_REPUTATION_API_URL,
                BuildConfig.REPUTATION_API_BASE_URL
            )?.trim().orEmpty().ifBlank { BuildConfig.REPUTATION_API_BASE_URL }
        )
    }

    fun update(transform: (ProtectionSettings) -> ProtectionSettings) {
        val next = transform(_settings.value)
        prefs.edit()
            .putBoolean(KEY_PROTECTION_ENABLED, next.protectionEnabled)
            .putInt(KEY_SUSPICIOUS_THRESHOLD, next.suspiciousThreshold)
            .putInt(KEY_HIGH_THRESHOLD, next.highThreshold)
            .putInt(KEY_CONTACT_OFFSET, next.contactTrustOffset)
            .putBoolean(KEY_ENABLE_LIVE_REPUTATION, next.enableLiveReputation)
            .putLong(KEY_AUTO_DISMISS_MS, next.autoDismissMs)
            .putString(KEY_REPUTATION_API_URL, next.reputationApiBaseUrl)
            .apply()
        _settings.value = next
    }

    companion object {
        private const val KEY_PROTECTION_ENABLED = "protection_enabled"
        private const val KEY_SUSPICIOUS_THRESHOLD = "suspicious_threshold"
        private const val KEY_HIGH_THRESHOLD = "high_threshold"
        private const val KEY_CONTACT_OFFSET = "contact_offset"
        private const val KEY_ENABLE_LIVE_REPUTATION = "enable_live_reputation"
        private const val KEY_AUTO_DISMISS_MS = "auto_dismiss_ms"
        private const val KEY_REPUTATION_API_URL = "reputation_api_url"
    }
}
