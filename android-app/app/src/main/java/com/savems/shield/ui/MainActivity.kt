package com.savems.shield.ui

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.GppGood
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.NotificationsActive
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material.icons.filled.VerifiedUser
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.savems.shield.SaveMsApplication
import com.savems.shield.data.AllowlistEntity
import com.savems.shield.data.JsonListCodec
import com.savems.shield.data.ProtectionSettings
import com.savems.shield.data.ScanRecordEntity
import com.savems.shield.engine.DecisionEngine
import com.savems.shield.services.MessagingNotificationListener
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.roundToInt

private val ShieldColorScheme = darkColorScheme(
    primary = Color(0xFF38BDF8),
    onPrimary = Color(0xFF082F49),
    secondary = Color(0xFF10B981),
    background = Color(0xFF0B1120),
    surface = Color(0xFF111827),
    surfaceVariant = Color(0xFF1E293B),
    onBackground = Color(0xFFF8FAFC),
    onSurface = Color(0xFFF1F5F9),
    onSurfaceVariant = Color(0xFF94A3B8),
    error = Color(0xFFEF4444)
)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val app = application as SaveMsApplication
        setContent {
            MaterialTheme(colorScheme = ShieldColorScheme) {
                SaveMsDashboardScreen(app = app)
            }
        }
    }
}

private enum class DashboardTab(val label: String) {
    HISTORY("Geçmiş"),
    ALLOWLIST("Beyaz Liste"),
    SETTINGS("Test & Ayarlar")
}

private data class PermissionState(
    val notificationListenerGranted: Boolean,
    val overlayGranted: Boolean,
    val contactsGranted: Boolean,
    val postNotificationsGranted: Boolean
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SaveMsDashboardScreen(app: SaveMsApplication) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val coroutineScope = rememberCoroutineScope()

    val settings by app.preferences.settings.collectAsState()
    val scanRecords by app.database.scanRecordDao().observeRecent(100).collectAsState(initial = emptyList())
    val allowlistEntries by app.database.allowlistDao().observeAll().collectAsState(initial = emptyList())
    val totalCount by app.database.scanRecordDao().observeTotalCount().collectAsState(initial = 0)
    val highRiskCount by app.database.scanRecordDao().observeHighRiskCount().collectAsState(initial = 0)
    val suspiciousCount by app.database.scanRecordDao().observeSuspiciousCount().collectAsState(initial = 0)

    var selectedTab by remember { mutableStateOf(DashboardTab.HISTORY) }
    var selectedRecord by remember { mutableStateOf<ScanRecordEntity?>(null) }
    var riskFilter by remember { mutableStateOf("all") }
    var showAddAllowlistDialog by remember { mutableStateOf(false) }

    fun readPermissions(): PermissionState {
        val postGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
        return PermissionState(
            notificationListenerGranted = MessagingNotificationListener.isNotificationAccessEnabled(context),
            overlayGranted = Settings.canDrawOverlays(context),
            contactsGranted = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.READ_CONTACTS
            ) == PackageManager.PERMISSION_GRANTED,
            postNotificationsGranted = postGranted
        )
    }

    var permissions by remember { mutableStateOf(readPermissions()) }

    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                permissions = readPermissions()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    val contactsPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { permissions = readPermissions() }

    val postNotifPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { permissions = readPermissions() }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                    titleContentColor = MaterialTheme.colorScheme.onSurface
                ),
                title = {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(
                            imageVector = Icons.Default.Security,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.size(24.dp)
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        Column {
                            Text(
                                text = "SaveMS Shield",
                                fontWeight = FontWeight.Bold,
                                fontSize = 18.sp
                            )
                            Text(
                                text = "Cihaz İçi Phishing & Smishing Koruması",
                                fontSize = 11.sp,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                },
                actions = {
                    if (selectedTab == DashboardTab.ALLOWLIST) {
                        IconButton(onClick = { showAddAllowlistDialog = true }) {
                            Icon(
                                imageVector = Icons.Default.Add,
                                contentDescription = "Beyaz listeye ekle",
                                tint = MaterialTheme.colorScheme.primary
                            )
                        }
                    }
                }
            )
        },
        bottomBar = {
            NavigationBar(containerColor = MaterialTheme.colorScheme.surface) {
                NavigationBarItem(
                    selected = selectedTab == DashboardTab.HISTORY,
                    onClick = { selectedTab = DashboardTab.HISTORY },
                    icon = { Icon(Icons.Default.History, contentDescription = null) },
                    label = { Text(DashboardTab.HISTORY.label) }
                )
                NavigationBarItem(
                    selected = selectedTab == DashboardTab.ALLOWLIST,
                    onClick = { selectedTab = DashboardTab.ALLOWLIST },
                    icon = { Icon(Icons.Default.VerifiedUser, contentDescription = null) },
                    label = { Text(DashboardTab.ALLOWLIST.label) }
                )
                NavigationBarItem(
                    selected = selectedTab == DashboardTab.SETTINGS,
                    onClick = { selectedTab = DashboardTab.SETTINGS },
                    icon = { Icon(Icons.Default.Tune, contentDescription = null) },
                    label = { Text(DashboardTab.SETTINGS.label) }
                )
            }
        }
    ) { innerPadding ->
        when (selectedTab) {
            DashboardTab.HISTORY -> {
                val filteredRecords = remember(scanRecords, riskFilter) {
                    if (riskFilter == "all") scanRecords else scanRecords.filter { it.riskLevel == riskFilter }
                }

                LazyColumn(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(innerPadding),
                    contentPadding = PaddingValues(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    item {
                        ProtectionStatusCard(
                            settings = settings,
                            permissions = permissions,
                            modelLoaded = app.tfidfClassifier.isReady,
                            onToggleProtection = { enabled ->
                                app.preferences.update { it.copy(protectionEnabled = enabled) }
                            }
                        )
                    }

                    // Permission Onboarding Cards (displayed prominently whenever required permissions are missing)
                    if (!permissions.notificationListenerGranted || !permissions.overlayGranted) {
                        item {
                            PermissionOnboardingSection(
                                permissions = permissions,
                                onOpenNotificationListenerSettings = {
                                    context.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
                                },
                                onOpenOverlaySettings = {
                                    val intent = Intent(
                                        Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                                        Uri.parse("package:${context.packageName}")
                                    )
                                    context.startActivity(intent)
                                },
                                onRequestContacts = {
                                    contactsPermissionLauncher.launch(Manifest.permission.READ_CONTACTS)
                                },
                                onRequestPostNotifications = {
                                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                                        postNotifPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                                    }
                                }
                            )
                        }
                    }

                    item {
                        SummaryMetricsRow(
                            totalCount = totalCount,
                            highRiskCount = highRiskCount,
                            suspiciousCount = suspiciousCount,
                            allowlistCount = allowlistEntries.size
                        )
                    }

                    item {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            listOf(
                                "all" to "Tümü",
                                "high" to "Yüksek Risk",
                                "suspicious" to "Şüpheli",
                                "safe" to "Güvenli"
                            ).forEach { (key, label) ->
                                FilterChip(
                                    selected = riskFilter == key,
                                    onClick = { riskFilter = key },
                                    label = { Text(label, fontSize = 12.sp) }
                                )
                            }
                        }
                    }

                    if (filteredRecords.isEmpty()) {
                        item {
                            EmptyStateCard(
                                title = "Henüz taranan mesaj yok",
                                subtitle = "WhatsApp, Telegram, Instagram DM veya SMS bildirimi geldiğinde analiz sonuçları yalnızca cihazınızda burada listelenir. Hemen denemek için 'Test & Ayarlar' sekmesini kullanabilirsiniz."
                            )
                        }
                    } else {
                        items(filteredRecords, key = { it.id }) { record ->
                            ScanRecordItemCard(
                                record = record,
                                onClick = { selectedRecord = record }
                            )
                        }
                    }
                }
            }

            DashboardTab.ALLOWLIST -> {
                LazyColumn(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(innerPadding),
                    contentPadding = PaddingValues(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    item {
                        Card(
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
                            shape = RoundedCornerShape(14.dp)
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(14.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Icon(
                                    imageVector = Icons.Default.Lock,
                                    contentDescription = null,
                                    tint = Color(0xFF10B981),
                                    modifier = Modifier.size(20.dp)
                                )
                                Spacer(modifier = Modifier.width(10.dp))
                                Text(
                                    text = "Beyaz liste yalnızca telefonunuzdaki yerel Room veritabanında saklanır. Güvenli işaretlenen gönderici ve alan adları için pop-up açılmaz.",
                                    fontSize = 12.sp,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                        }
                    }

                    if (allowlistEntries.isEmpty()) {
                        item {
                            EmptyStateCard(
                                title = "Beyaz liste boş",
                                subtitle = "Mini pop-up üzerinden 'Güvenli İşaretle' dediğinizde veya sağ üstteki '+' butonuyla eklediğinizde burada görünür."
                            )
                        }
                    } else {
                        items(allowlistEntries, key = { it.id }) { entry ->
                            AllowlistEntryCard(
                                entry = entry,
                                onDelete = {
                                    coroutineScope.launch(Dispatchers.IO) {
                                        app.database.allowlistDao().deleteById(entry.id)
                                    }
                                }
                            )
                        }
                    }
                }
            }

            DashboardTab.SETTINGS -> {
                TestAndSettingsScreen(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(innerPadding),
                    app = app,
                    settings = settings,
                    permissions = permissions,
                    onRequestContacts = {
                        contactsPermissionLauncher.launch(Manifest.permission.READ_CONTACTS)
                    },
                    onOpenOverlaySettings = {
                        val intent = Intent(
                            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                            Uri.parse("package:${context.packageName}")
                        )
                        context.startActivity(intent)
                    },
                    onOpenNotificationListenerSettings = {
                        context.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
                    }
                )
            }
        }
    }

    // Risk Detail Bottom Sheet
    val recordForSheet = selectedRecord
    if (recordForSheet != null) {
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ModalBottomSheet(
            onDismissRequest = { selectedRecord = null },
            sheetState = sheetState,
            containerColor = MaterialTheme.colorScheme.surface
        ) {
            RiskDetailBottomSheetContent(
                record = recordForSheet,
                onMarkSafe = {
                    coroutineScope.launch(Dispatchers.IO) {
                        val normalizedSender = AllowlistEntity.normalizeSender(recordForSheet.sender)
                        if (normalizedSender.isNotBlank()) {
                            app.database.allowlistDao().upsert(
                                AllowlistEntity(
                                    entryType = AllowlistEntity.TYPE_SENDER,
                                    value = normalizedSender,
                                    displayLabel = recordForSheet.sender,
                                    note = "Detay ekranından güvenli işaretlendi"
                                )
                            )
                        }
                        recordForSheet.extractedDomains().firstOrNull()?.let { domain ->
                            val cleanDomain = AllowlistEntity.normalizeDomain(domain)
                            app.database.allowlistDao().upsert(
                                AllowlistEntity(
                                    entryType = AllowlistEntity.TYPE_DOMAIN,
                                    value = cleanDomain,
                                    displayLabel = cleanDomain,
                                    note = "Detay ekranından güvenli işaretlendi"
                                )
                            )
                        }
                        app.database.scanRecordDao().markSafeById(recordForSheet.id)
                        withContext(Dispatchers.Main) {
                            Toast.makeText(context, "Beyaz listeye eklendi", Toast.LENGTH_SHORT).show()
                            selectedRecord = null
                        }
                    }
                },
                onClose = { selectedRecord = null }
            )
        }
    }

    if (showAddAllowlistDialog) {
        AddAllowlistDialog(
            onDismiss = { showAddAllowlistDialog = false },
            onAdd = { type, rawValue, note ->
                val normalized = if (type == AllowlistEntity.TYPE_DOMAIN) {
                    AllowlistEntity.normalizeDomain(rawValue)
                } else {
                    AllowlistEntity.normalizeSender(rawValue)
                }
                if (normalized.isNotBlank()) {
                    coroutineScope.launch(Dispatchers.IO) {
                        app.database.allowlistDao().upsert(
                            AllowlistEntity(
                                entryType = type,
                                value = normalized,
                                displayLabel = rawValue.trim(),
                                note = note.ifBlank { "Manuel eklendi" }
                            )
                        )
                    }
                }
                showAddAllowlistDialog = false
            }
        )
    }
}

@Composable
private fun ProtectionStatusCard(
    settings: ProtectionSettings,
    permissions: PermissionState,
    modelLoaded: Boolean,
    onToggleProtection: (Boolean) -> Unit
) {
    val allRequiredGranted = permissions.notificationListenerGranted && permissions.overlayGranted
    val isActive = settings.protectionEnabled && allRequiredGranted

    val statusColor = when {
        isActive -> Color(0xFF10B981)
        !settings.protectionEnabled -> Color(0xFF64748B)
        else -> Color(0xFFF59E0B)
    }

    val statusTitle = when {
        isActive -> "Gerçek Zamanlı Koruma Aktif"
        !settings.protectionEnabled -> "Koruma Duraklatıldı"
        else -> "Kurulum İzinleri Bekleniyor"
    }

    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        shape = RoundedCornerShape(18.dp),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box(
                    modifier = Modifier
                        .size(44.dp)
                        .clip(CircleShape)
                        .background(statusColor.copy(alpha = 0.16f)),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = if (isActive) Icons.Default.GppGood else Icons.Default.Warning,
                        contentDescription = null,
                        tint = statusColor,
                        modifier = Modifier.size(24.dp)
                    )
                }
                Spacer(modifier = Modifier.width(12.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = statusTitle,
                        fontWeight = FontWeight.Bold,
                        fontSize = 15.sp,
                        color = MaterialTheme.colorScheme.onSurface
                    )
                    Text(
                        text = "WhatsApp • Telegram • Instagram • SMS",
                        fontSize = 11.5.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
                Switch(
                    checked = settings.protectionEnabled,
                    onCheckedChange = onToggleProtection
                )
            }

            Spacer(modifier = Modifier.height(12.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                StatusPill(
                    text = "0 Bayt Mesaj Aktarımı",
                    color = Color(0xFF10B981),
                    modifier = Modifier.weight(1f)
                )
                StatusPill(
                    text = if (modelLoaded) "Offline TF-IDF Hazır" else "Kural Motoru Aktif",
                    color = Color(0xFF38BDF8),
                    modifier = Modifier.weight(1f)
                )
            }
        }
    }
}

@Composable
private fun StatusPill(text: String, color: Color, modifier: Modifier = Modifier) {
    Surface(
        color = color.copy(alpha = 0.14f),
        shape = RoundedCornerShape(10.dp),
        modifier = modifier
    ) {
        Text(
            text = text,
            color = color,
            fontSize = 11.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)
        )
    }
}

@Composable
private fun PermissionOnboardingSection(
    permissions: PermissionState,
    onOpenNotificationListenerSettings: () -> Unit,
    onOpenOverlaySettings: () -> Unit,
    onRequestContacts: () -> Unit,
    onRequestPostNotifications: () -> Unit
) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(
            text = "Gerekli Güvenlik İzinleri",
            fontWeight = FontWeight.Bold,
            fontSize = 14.sp,
            color = MaterialTheme.colorScheme.onBackground
        )

        PermissionCard(
            title = "1. Bildirim Erişimi (Notification Listener)",
            description = "WhatsApp, Telegram, Instagram DM ve SMS bildirimlerini cihaz içinde anlık analiz etmek için gereklidir.",
            granted = permissions.notificationListenerGranted,
            actionLabel = "Bildirim İznini Aç",
            onClick = onOpenNotificationListenerSettings
        )

        PermissionCard(
            title = "2. Diğer Uygulamaların Üzerinde Göster",
            description = "Mesajı okurken ekranı kilitlemeden üstte mini risk uyarısı (overlay) göstermek için gereklidir.",
            granted = permissions.overlayGranted,
            actionLabel = "Overlay İznini Aç",
            onClick = onOpenOverlaySettings
        )

        if (!permissions.contactsGranted) {
            PermissionCard(
                title = "3. Rehber Kontrolü (Opsiyonel • %100 Yerel)",
                description = "Kayıtlı kişilerde yanlış alarmı azaltır (OTP kodu talebi hariç). Rehber verisi asla dışarı çıkmaz.",
                granted = false,
                actionLabel = "İzin Ver",
                onClick = onRequestContacts
            )
        }

        if (!permissions.postNotificationsGranted && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            PermissionCard(
                title = "4. Bildirim İzni (Android 13+)",
                description = "Koruma durumu uyarıları için sistem bildirimi izni.",
                granted = false,
                actionLabel = "İzin Ver",
                onClick = onRequestPostNotifications
            )
        }
    }
}

@Composable
private fun PermissionCard(
    title: String,
    description: String,
    granted: Boolean,
    actionLabel: String,
    onClick: () -> Unit
) {
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
        shape = RoundedCornerShape(14.dp),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    imageVector = if (granted) Icons.Default.CheckCircle else Icons.Default.NotificationsActive,
                    contentDescription = null,
                    tint = if (granted) Color(0xFF10B981) else Color(0xFFF59E0B),
                    modifier = Modifier.size(20.dp)
                )
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = title,
                    fontWeight = FontWeight.SemiBold,
                    fontSize = 13.5.sp,
                    modifier = Modifier.weight(1f)
                )
            }
            Spacer(modifier = Modifier.height(6.dp))
            Text(
                text = description,
                fontSize = 12.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            if (!granted) {
                Spacer(modifier = Modifier.height(10.dp))
                Button(
                    onClick = onClick,
                    shape = RoundedCornerShape(10.dp),
                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp)
                ) {
                    Text(actionLabel, fontSize = 12.sp)
                }
            }
        }
    }
}

@Composable
private fun SummaryMetricsRow(
    totalCount: Int,
    highRiskCount: Int,
    suspiciousCount: Int,
    allowlistCount: Int
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        MetricBox("Taranan", totalCount.toString(), Color(0xFF38BDF8), Modifier.weight(1f))
        MetricBox("Yüksek Risk", highRiskCount.toString(), Color(0xFFEF4444), Modifier.weight(1f))
        MetricBox("Şüpheli", suspiciousCount.toString(), Color(0xFFF59E0B), Modifier.weight(1f))
        MetricBox("Güvenli", allowlistCount.toString(), Color(0xFF10B981), Modifier.weight(1f))
    }
}

@Composable
private fun MetricBox(label: String, value: String, color: Color, modifier: Modifier = Modifier) {
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        shape = RoundedCornerShape(12.dp),
        modifier = modifier
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = 10.dp, horizontal = 8.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Text(text = value, fontWeight = FontWeight.Bold, fontSize = 18.sp, color = color)
            Text(text = label, fontSize = 10.5.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun ScanRecordItemCard(
    record: ScanRecordEntity,
    onClick: () -> Unit
) {
    val badgeColor = riskColor(record.riskLevel)
    val dateFormatter = remember { SimpleDateFormat("HH:mm • dd MMM", Locale("tr", "TR")) }
    val timeLabel = remember(record.timestampMs) { dateFormatter.format(Date(record.timestampMs)) }
    val reasons = remember(record.summaryReasonsJson) { record.summaryReasons() }

    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        shape = RoundedCornerShape(14.dp),
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
    ) {
        Column(modifier = Modifier.padding(14.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Surface(
                    color = badgeColor.copy(alpha = 0.16f),
                    shape = RoundedCornerShape(8.dp)
                ) {
                    Text(
                        text = "%${record.finalScore}",
                        color = badgeColor,
                        fontWeight = FontWeight.Bold,
                        fontSize = 12.sp,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
                    )
                }
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = DecisionEngine.formatChannelName(record.channel),
                    fontSize = 11.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.primary
                )
                Spacer(modifier = Modifier.width(6.dp))
                Text(
                    text = "• ${record.sender}",
                    fontSize = 12.5.sp,
                    fontWeight = FontWeight.Medium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )
                Text(
                    text = timeLabel,
                    fontSize = 10.5.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }

            Spacer(modifier = Modifier.height(6.dp))
            Text(
                text = record.messageText,
                fontSize = 12.5.sp,
                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.9f),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )

            Spacer(modifier = Modifier.height(8.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = reasons.take(2).joinToString(" • ").ifBlank {
                        if (record.riskLevel == "safe") "Risk sinyali saptanmadı" else "Şüpheli kalıp"
                    },
                    fontSize = 11.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = String.format(Locale.US, "%.1f ms", record.onDeviceLatencyMs),
                    fontSize = 10.5.sp,
                    color = Color(0xFF94A3B8)
                )
            }
        }
    }
}

@Composable
private fun RiskDetailBottomSheetContent(
    record: ScanRecordEntity,
    onMarkSafe: () -> Unit,
    onClose: () -> Unit
) {
    val detailedReasons = remember(record.detailedReasonsJson) { record.detailedReasons() }
    val domains = remember(record.extractedDomainsJson) { record.extractedDomains() }
    val badgeColor = riskColor(record.riskLevel)

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp, vertical = 12.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Surface(
                color = badgeColor.copy(alpha = 0.16f),
                shape = RoundedCornerShape(10.dp)
            ) {
                Text(
                    text = "${riskLabelTr(record.riskLevel)} (%${record.finalScore})",
                    color = badgeColor,
                    fontWeight = FontWeight.Bold,
                    fontSize = 13.sp,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp)
                )
            }
            Spacer(modifier = Modifier.width(10.dp))
            Text(
                text = "${DecisionEngine.formatChannelName(record.channel)} • ${record.sender}",
                fontWeight = FontWeight.SemiBold,
                fontSize = 13.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }

        Spacer(modifier = Modifier.height(14.dp))
        Surface(
            color = MaterialTheme.colorScheme.surfaceVariant,
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.fillMaxWidth()
        ) {
            Text(
                text = record.messageText,
                fontSize = 13.sp,
                modifier = Modifier.padding(12.dp)
            )
        }

        Spacer(modifier = Modifier.height(16.dp))
        Text("Çok Katmanlı Analiz Skoru", fontWeight = FontWeight.Bold, fontSize = 13.5.sp)
        Spacer(modifier = Modifier.height(8.dp))

        LayerScoreBar("Katman 1: Cihaz İçi Kural & URL Motoru", record.ruleScore)
        Spacer(modifier = Modifier.height(8.dp))
        LayerScoreBar("Katman 2: Offline Türkçe NLP (TF-IDF)", record.nlpScore)
        Spacer(modifier = Modifier.height(8.dp))
        if (record.reputationScore != null) {
            LayerScoreBar("Katman 3: Domain İtibar & WHOIS API", record.reputationScore)
        } else {
            Text(
                text = "Katman 3 (Domain İtibarı): ${if (domains.isEmpty()) "URL olmadığı için çağrılmadı (0 bayt)" else "Çevrimdışı / beklemede"}",
                fontSize = 12.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }

        if (domains.isNotEmpty()) {
            Spacer(modifier = Modifier.height(12.dp))
            Text(
                text = "Ayıklanan Alan Adları (Sadece bunlar sorgulanır): ${domains.joinToString(", ")}",
                fontSize = 11.5.sp,
                color = Color(0xFF38BDF8)
            )
        }

        Spacer(modifier = Modifier.height(14.dp))
        Text("Tespit Nedenleri", fontWeight = FontWeight.Bold, fontSize = 13.5.sp)
        Spacer(modifier = Modifier.height(6.dp))

        if (detailedReasons.isEmpty()) {
            Text(
                text = "• Bu mesajda phishing veya sosyal mühendislik sinyali tespit edilmedi.",
                fontSize = 12.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        } else {
            detailedReasons.forEach { reason ->
                Text(
                    text = "• $reason",
                    fontSize = 12.sp,
                    color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.9f),
                    modifier = Modifier.padding(vertical = 3.dp)
                )
            }
        }

        Spacer(modifier = Modifier.height(12.dp))
        HorizontalDivider(color = MaterialTheme.colorScheme.surfaceVariant)
        Spacer(modifier = Modifier.height(12.dp))

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            if (!record.markedSafeByUser && !record.allowlisted) {
                Button(
                    onClick = onMarkSafe,
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF059669)),
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier.weight(1f)
                ) {
                    Text("Güvenli İşaretle", color = Color.White, fontSize = 12.5.sp)
                }
            }
            OutlinedButton(
                onClick = onClose,
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier.weight(1f)
            ) {
                Text("Kapat", fontSize = 12.5.sp)
            }
        }
        Spacer(modifier = Modifier.height(20.dp))
    }
}

@Composable
private fun LayerScoreBar(label: String, score: Int) {
    val barColor = when {
        score >= 70 -> Color(0xFFEF4444)
        score >= 40 -> Color(0xFFF59E0B)
        else -> Color(0xFF10B981)
    }
    Column {
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(text = label, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(text = "%$score", fontSize = 12.sp, fontWeight = FontWeight.Bold, color = barColor)
        }
        Spacer(modifier = Modifier.height(4.dp))
        LinearProgressIndicator(
            progress = { (score / 100f).coerceIn(0f, 1f) },
            color = barColor,
            trackColor = MaterialTheme.colorScheme.surfaceVariant,
            modifier = Modifier
                .fillMaxWidth()
                .height(6.dp)
                .clip(RoundedCornerShape(4.dp))
        )
    }
}

@Composable
private fun AllowlistEntryCard(
    entry: AllowlistEntity,
    onDelete: () -> Unit
) {
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier.fillMaxWidth()
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = entry.displayLabel,
                    fontWeight = FontWeight.SemiBold,
                    fontSize = 13.5.sp
                )
                Text(
                    text = "${if (entry.entryType == AllowlistEntity.TYPE_DOMAIN) "Alan Adı" else "Gönderici"} • ${entry.note}",
                    fontSize = 11.5.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            IconButton(onClick = onDelete) {
                Icon(
                    imageVector = Icons.Default.Delete,
                    contentDescription = "Sil",
                    tint = Color(0xFFEF4444)
                )
            }
        }
    }
}

@Composable
private fun AddAllowlistDialog(
    onDismiss: () -> Unit,
    onAdd: (entryType: String, value: String, note: String) -> Unit
) {
    var entryType by remember { mutableStateOf(AllowlistEntity.TYPE_SENDER) }
    var valueText by remember { mutableStateOf("") }
    var noteText by remember { mutableStateOf("") }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Beyaz Listeye Ekle", fontSize = 16.sp, fontWeight = FontWeight.Bold) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(
                        selected = entryType == AllowlistEntity.TYPE_SENDER,
                        onClick = { entryType = AllowlistEntity.TYPE_SENDER },
                        label = { Text("Gönderici / Numara") }
                    )
                    FilterChip(
                        selected = entryType == AllowlistEntity.TYPE_DOMAIN,
                        onClick = { entryType = AllowlistEntity.TYPE_DOMAIN },
                        label = { Text("Alan Adı") }
                    )
                }
                OutlinedTextField(
                    value = valueText,
                    onValueChange = { valueText = it },
                    label = {
                        Text(if (entryType == AllowlistEntity.TYPE_DOMAIN) "ör. ptt.gov.tr" else "ör. DEMO-SENDER")
                    },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = noteText,
                    onValueChange = { noteText = it },
                    label = { Text("Not (opsiyonel)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
            }
        },
        confirmButton = {
            Button(
                onClick = { onAdd(entryType, valueText, noteText) },
                enabled = valueText.isNotBlank()
            ) {
                Text("Kaydet")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("İptal") }
        }
    )
}

@Composable
private fun TestAndSettingsScreen(
    modifier: Modifier,
    app: SaveMsApplication,
    settings: ProtectionSettings,
    permissions: PermissionState,
    onRequestContacts: () -> Unit,
    onOpenOverlaySettings: () -> Unit,
    onOpenNotificationListenerSettings: () -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var testSender by remember { mutableStateOf("DEMO-SENDER") }
    var testMessage by remember {
        mutableStateOf("PTT Kargo: Adres eksik olduğu için paketiniz teslim edilemedi. 24 saat içinde güncelleyin: https://ptt-odeme.example/takip")
    }
    var testIsKnownContact by remember { mutableStateOf(false) }
    var testSummary by remember { mutableStateOf<String?>(null) }
    var apiUrlInput by remember(settings.reputationApiBaseUrl) { mutableStateOf(settings.reputationApiBaseUrl) }
    var suspiciousSlider by remember(settings.suspiciousThreshold) { mutableIntStateOf(settings.suspiciousThreshold) }
    var highSlider by remember(settings.highThreshold) { mutableIntStateOf(settings.highThreshold) }

    Column(
        modifier = modifier
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        // Local Interactive Simulator Card
        Card(
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
            shape = RoundedCornerShape(16.dp)
        ) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text("Cihaz İçi Canlı Test & Mini Pop-up Önizleme", fontWeight = FontWeight.Bold, fontSize = 15.sp)
                Text(
                    text = "Gerçek mesaj beklemeden Kural + Offline TF-IDF + Overlay akışını telefonunuzda test edin.",
                    fontSize = 12.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )

                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    OutlinedButton(
                        onClick = {
                            testSender = "DEMO-SENDER"
                            testMessage = "PTT Kargo: Adres eksik olduğu için paketiniz teslim edilemedi. 24 saat içinde güncelleyin: https://ptt-odeme.example/takip"
                            testIsKnownContact = false
                        },
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp)
                    ) { Text("Sahte Kargo", fontSize = 11.sp) }
                    OutlinedButton(
                        onClick = {
                            testSender = "Ahmet (Rehber)"
                            testMessage = "Kanka yanlışlıkla senin numarana 6 haneli doğrulama kodu gitti, acil bana atar mısın?"
                            testIsKnownContact = true
                        },
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp)
                    ) { Text("OTP İstisnası", fontSize = 11.sp) }
                    OutlinedButton(
                        onClick = {
                            testSender = "Annem"
                            testMessage = "Akşam yemeğe geliyor musun, görüşürüz!"
                            testIsKnownContact = true
                        },
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp)
                    ) { Text("Normal", fontSize = 11.sp) }
                }

                OutlinedTextField(
                    value = testSender,
                    onValueChange = { testSender = it },
                    label = { Text("Gönderici") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = testMessage,
                    onValueChange = { testMessage = it },
                    label = { Text("Mesaj Metni") },
                    minLines = 3,
                    modifier = Modifier.fillMaxWidth()
                )

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text("Rehberde kayıtlı kişi olarak simüle et", fontSize = 12.5.sp)
                    Switch(checked = testIsKnownContact, onCheckedChange = { testIsKnownContact = it })
                }

                Button(
                    onClick = {
                        scope.launch(Dispatchers.Default) {
                            val startNs = System.nanoTime()
                            val ruleRes = app.ruleEngine.analyze(testMessage)
                            val nlpRes = app.tfidfClassifier.classify(testMessage)
                            val alertKey = "manual_test_${System.currentTimeMillis()}"
                            val initial = app.decisionEngine.evaluate(
                                alertKey = alertKey,
                                scanId = null,
                                channel = "whatsapp",
                                sender = testSender,
                                ruleResult = ruleRes,
                                nlpResult = nlpRes,
                                reputationResult = null,
                                isKnownContact = testIsKnownContact,
                                settings = app.preferences.current,
                                reputationPending = app.preferences.current.enableLiveReputation && ruleRes.extractedDomains.isNotEmpty()
                            )
                            val onDeviceMs = (System.nanoTime() - startNs) / 1_000_000f
                            val entity = ScanRecordEntity(
                                timestampMs = System.currentTimeMillis(),
                                channel = "whatsapp",
                                sender = testSender,
                                messageText = testMessage,
                                isKnownContact = testIsKnownContact,
                                finalScore = initial.finalScore,
                                riskLevel = initial.riskLevel.wireValue,
                                action = initial.action,
                                ruleScore = ruleRes.score,
                                nlpScore = nlpRes.score,
                                reputationScore = null,
                                summaryReasonsJson = JsonListCodec.encode(initial.summaryReasons),
                                detailedReasonsJson = JsonListCodec.encode(initial.detailedReasons),
                                extractedDomainsJson = JsonListCodec.encode(ruleRes.extractedDomains),
                                extractedUrlsJson = JsonListCodec.encode(ruleRes.extractedUrls),
                                isOtpRequest = ruleRes.isOtpRequest,
                                otpExceptionTriggered = initial.otpExceptionTriggered,
                                contactOffsetApplied = initial.contactOffsetApplied,
                                allowlisted = initial.allowlisted,
                                onDeviceLatencyMs = onDeviceMs,
                                totalLatencyMs = onDeviceMs,
                                reputationChecked = false
                            )
                            val scanId = withContext(Dispatchers.IO) {
                                app.database.scanRecordDao().insert(entity)
                            }

                            val popup = initial.popupModel?.copy(scanId = scanId)
                            if (initial.shouldShowPopup && popup != null && app.overlayManager.canDrawOverlay()) {
                                app.overlayManager.showOrUpdate(popup)
                            }

                            withContext(Dispatchers.Main) {
                                testSummary = "Skor: %${initial.finalScore} (${riskLabelTr(initial.riskLevel.wireValue)}) • " +
                                    "Kural: ${ruleRes.score} • NLP: ${nlpRes.score} • Süre: ${String.format(Locale.US, "%.1f", onDeviceMs)} ms"
                            }

                            if (app.preferences.current.enableLiveReputation && ruleRes.extractedDomains.isNotEmpty() && !initial.allowlisted) {
                                val rep = app.reputationClient.checkReputation(
                                    domains = ruleRes.extractedDomains,
                                    urls = ruleRes.extractedUrls,
                                    liveLookup = true
                                )
                                val updated = app.decisionEngine.evaluate(
                                    alertKey = alertKey,
                                    scanId = scanId,
                                    channel = "whatsapp",
                                    sender = testSender,
                                    ruleResult = ruleRes,
                                    nlpResult = nlpRes,
                                    reputationResult = rep,
                                    isKnownContact = testIsKnownContact,
                                    settings = app.preferences.current,
                                    reputationPending = false
                                )
                                val totalMs = (System.nanoTime() - startNs) / 1_000_000f
                                withContext(Dispatchers.IO) {
                                    app.database.scanRecordDao().update(
                                        entity.copy(
                                            id = scanId,
                                            finalScore = updated.finalScore,
                                            riskLevel = updated.riskLevel.wireValue,
                                            action = updated.action,
                                            reputationScore = if (rep.reachable) rep.score else null,
                                            summaryReasonsJson = JsonListCodec.encode(updated.summaryReasons),
                                            detailedReasonsJson = JsonListCodec.encode(updated.detailedReasons),
                                            totalLatencyMs = totalMs,
                                            reputationChecked = rep.reachable
                                        )
                                    )
                                }
                                updated.popupModel?.copy(scanId = scanId)?.let { updPopup ->
                                    if (updated.shouldShowPopup && app.overlayManager.canDrawOverlay()) {
                                        app.overlayManager.showOrUpdate(updPopup)
                                    }
                                }
                            }
                        }
                    },
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(10.dp)
                ) {
                    Text("Cihaz İçinde Analiz Et & Pop-up Göster")
                }

                testSummary?.let { summary ->
                    Surface(
                        color = MaterialTheme.colorScheme.surfaceVariant,
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text(
                            text = summary,
                            fontSize = 12.sp,
                            color = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.padding(10.dp)
                        )
                    }
                }
            }
        }

        // Calibration & Domain API Settings Card
        Card(
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
            shape = RoundedCornerShape(16.dp)
        ) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text("Kalibrasyon & Domain İtibar Ayarları", fontWeight = FontWeight.Bold, fontSize = 15.sp)

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("Asenkron Domain İtibar API", fontSize = 13.sp, fontWeight = FontWeight.Medium)
                        Text(
                            "Yalnızca mesajdaki alan adı gönderilir (0 mesaj içeriği).",
                            fontSize = 11.5.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    Switch(
                        checked = settings.enableLiveReputation,
                        onCheckedChange = { enabled ->
                            app.preferences.update { it.copy(enableLiveReputation = enabled) }
                        }
                    )
                }

                OutlinedTextField(
                    value = apiUrlInput,
                    onValueChange = { apiUrlInput = it },
                    label = { Text("Domain İtibar API Adresi") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedButton(
                    onClick = {
                        app.preferences.update { it.copy(reputationApiBaseUrl = apiUrlInput.trim()) }
                        Toast.makeText(context, "API adresi kaydedildi", Toast.LENGTH_SHORT).show()
                    },
                    shape = RoundedCornerShape(10.dp)
                ) {
                    Text("API Adresini Güncelle", fontSize = 12.sp)
                }

                Text("Şüpheli Eşiği (Sarı Pop-up): %$suspiciousSlider", fontSize = 12.5.sp)
                Slider(
                    value = suspiciousSlider.toFloat(),
                    onValueChange = { suspiciousSlider = it.roundToInt() },
                    onValueChangeFinished = {
                        app.preferences.update { it.copy(suspiciousThreshold = suspiciousSlider) }
                    },
                    valueRange = 25f..60f
                )

                Text("Yüksek Risk Eşiği (Kırmızı Pop-up): %$highSlider", fontSize = 12.5.sp)
                Slider(
                    value = highSlider.toFloat(),
                    onValueChange = { highSlider = it.roundToInt() },
                    onValueChangeFinished = {
                        app.preferences.update { it.copy(highThreshold = highSlider) }
                    },
                    valueRange = 60f..90f
                )

                HorizontalDivider(color = MaterialTheme.colorScheme.surfaceVariant)

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = onOpenNotificationListenerSettings, modifier = Modifier.weight(1f)) {
                        Text(
                            if (permissions.notificationListenerGranted) "Bildirim ✓" else "Bildirim İzni",
                            fontSize = 11.5.sp
                        )
                    }
                    OutlinedButton(onClick = onOpenOverlaySettings, modifier = Modifier.weight(1f)) {
                        Text(
                            if (permissions.overlayGranted) "Overlay ✓" else "Overlay İzni",
                            fontSize = 11.5.sp
                        )
                    }
                    OutlinedButton(onClick = onRequestContacts, modifier = Modifier.weight(1f)) {
                        Text(
                            if (permissions.contactsGranted) "Rehber ✓" else "Rehber İzni",
                            fontSize = 11.5.sp
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun EmptyStateCard(title: String, subtitle: String) {
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        shape = RoundedCornerShape(14.dp),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(20.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Text(text = title, fontWeight = FontWeight.SemiBold, fontSize = 14.5.sp)
            Spacer(modifier = Modifier.height(6.dp))
            Text(
                text = subtitle,
                fontSize = 12.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}

private fun riskColor(riskLevel: String): Color = when (riskLevel.lowercase()) {
    "high" -> Color(0xFFEF4444)
    "suspicious" -> Color(0xFFF59E0B)
    else -> Color(0xFF10B981)
}

private fun riskLabelTr(riskLevel: String): String = when (riskLevel.lowercase()) {
    "high" -> "YÜKSEK RİSK"
    "suspicious" -> "ŞÜPHELİ"
    else -> "GÜVENLİ"
}
