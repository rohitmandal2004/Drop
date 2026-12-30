package com.droplink.app

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.droplink.app.service.TransferForegroundService
import com.droplink.app.theme.DropLinkColors
import com.droplink.app.theme.DropLinkTheme
import com.droplink.app.worker.TransferRetryWorker

class MainActivity : ComponentActivity() {
    private val sharedUrisState = mutableStateListOf<Uri>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        handleShareIntent(intent)

        setContent {
            DropLinkTheme {
                DropLinkAndroidRoot(
                    sharedUris = sharedUrisState,
                    onStartForegroundDemo = { pct ->
                        TransferForegroundService.startOrUpdate(
                            this,
                            "Transferring files...",
                            pct
                        )
                    },
                    onScheduleRetry = {
                        TransferRetryWorker.enqueueWhenConnected(this)
                    }
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleShareIntent(intent)
    }

    private fun handleShareIntent(intent: Intent?) {
        if (intent == null) return
        when (intent.action) {
            Intent.ACTION_SEND -> {
                val uri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra(Intent.EXTRA_STREAM)
                }
                if (uri != null) sharedUrisState.add(uri)
            }

            Intent.ACTION_SEND_MULTIPLE -> {
                val uris = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM)
                }
                if (uris != null) sharedUrisState.addAll(uris)
            }
        }
    }
}

@Composable
fun DropLinkAndroidRoot(
    sharedUris: List<Uri>,
    onStartForegroundDemo: (Int) -> Unit,
    onScheduleRetry: () -> Unit
) {
    var selectedTab by remember { mutableIntStateOf(0) }
    var pairingCode by remember { mutableStateOf("") }
    var saveTreeUri by remember { mutableStateOf<Uri?>(null) }
    val pickedUris = remember { mutableStateListOf<Uri>() }

    val openDocsLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenMultipleDocuments()
    ) { uris ->
        pickedUris.addAll(uris)
    }

    val openTreeLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocumentTree()
    ) { uri ->
        saveTreeUri = uri
    }

    Scaffold(
        containerColor = DropLinkColors.Background,
        bottomBar = {
            NavigationBar(containerColor = DropLinkColors.Secondary) {
                listOf("Dashboard", "Pair", "Send", "Receive").forEachIndexed { idx, label ->
                    NavigationBarItem(
                        selected = selectedTab == idx,
                        onClick = { selectedTab = idx },
                        icon = {},
                        label = { Text(label) }
                    )
                }
            }
        }
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .padding(innerPadding)
                .fillMaxSize()
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            Text(
                text = "DropLink",
                style = MaterialTheme.typography.headlineSmall,
                color = DropLinkColors.Primary
            )
            Text(
                text = "One network. Every device. Share without limits.",
                style = MaterialTheme.typography.bodySmall,
                color = DropLinkColors.Muted
            )

            when (selectedTab) {
                0 -> {
                    Surface(
                        color = DropLinkColors.Card,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .border(1.dp, DropLinkColors.Border, RoundedCornerShape(12.dp))
                    ) {
                        Column(
                            modifier = Modifier.padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Text("Share Sheet Queue: ${sharedUris.size} item(s)", color = DropLinkColors.Text)
                            Text("Selected Files: ${pickedUris.size} item(s)", color = DropLinkColors.Muted)
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Button(onClick = { openDocsLauncher.launch(arrayOf("*/*")) }) {
                                    Text("Pick Files (SAF)")
                                }
                                OutlinedButton(onClick = onScheduleRetry) {
                                    Text("Sync Queue")
                                }
                            }
                        }
                    }
                }

                1 -> {
                    OutlinedTextField(
                        value = pairingCode,
                        onValueChange = { pairingCode = it.uppercase() },
                        label = { Text("8-Character Pairing Code") },
                        modifier = Modifier.fillMaxWidth()
                    )
                }

                2 -> {
                    Button(onClick = {
                        openDocsLauncher.launch(arrayOf("*/*"))
                        onStartForegroundDemo(10)
                    }) {
                        Text("Select & Send via WebRTC")
                    }
                }

                3 -> {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(
                            text = saveTreeUri?.toString() ?: "No download folder chosen",
                            color = DropLinkColors.Muted
                        )
                        Button(onClick = { openTreeLauncher.launch(null) }) {
                            Text("Choose Download Folder (SAF)")
                        }
                    }
                }
            }
        }
    }
}
