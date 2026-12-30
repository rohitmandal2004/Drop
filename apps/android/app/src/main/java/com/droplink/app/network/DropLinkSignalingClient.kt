package com.droplink.app.network

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.net.URLEncoder
import java.util.UUID

class DropLinkSignalingClient(
    private val baseUrl: String,
    private val wsUrl: String,
    private val accessTokenProvider: () -> String?
) {
    private val http = OkHttpClient()
    private var webSocket: WebSocket? = null
    private var deviceId: String = ""

    interface Listener {
        fun onConnected()
        fun onSignal(envelope: JSONObject)
        fun onDisconnected(reason: String)
    }

    suspend fun registerDevice(deviceName: String, fingerprint: String): JSONObject =
        withContext(Dispatchers.IO) {
            val body = JSONObject()
                .put("name", deviceName)
                .put("platform", "android")
                .put("device_fingerprint", fingerprint)
                .put("app_version", "0.1.0")
            postJson("/api/v1/devices/register", body)
        }

    suspend fun joinSession(deviceId: String, pairingCode: String? = null, qrToken: String? = null): JSONObject =
        withContext(Dispatchers.IO) {
            val body = JSONObject().put("device_id", deviceId)
            if (pairingCode != null) body.put("pairing_code", pairingCode)
            if (qrToken != null) body.put("qr_token", qrToken)
            postJson("/api/v1/sessions/join", body)
        }

    suspend fun createSession(deviceId: String): JSONObject =
        withContext(Dispatchers.IO) {
            val body = JSONObject()
                .put("device_id", deviceId)
                .put("pairing_method", "qr")
            postJson("/api/v1/sessions", body)
        }

    suspend fun approveSession(sessionId: String, approved: Boolean): JSONObject =
        withContext(Dispatchers.IO) {
            val body = JSONObject().put("approved", approved)
            postJson("/api/v1/sessions/$sessionId/approve", body)
        }

    fun connectWebSocket(deviceId: String, listener: Listener) {
        val token = accessTokenProvider() ?: return
        this.deviceId = deviceId
        val fullUrl =
            "${wsUrl.trimEnd('/')}/ws/signaling?token=${URLEncoder.encode(token, "UTF-8")}&device_id=${URLEncoder.encode(deviceId, "UTF-8")}"
        val req = Request.Builder().url(fullUrl).build()
        webSocket = http.newWebSocket(
            req,
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    listener.onConnected()
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    runCatching { JSONObject(text) }.onSuccess { listener.onSignal(it) }
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    listener.onDisconnected(reason)
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    listener.onDisconnected(t.message ?: "WebSocket failure")
                }
            }
        )
    }

    fun sendSignal(type: String, sessionId: String?, targetDeviceId: String?, payload: JSONObject) {
        val env = JSONObject()
            .put("type", type)
            .put("sessionId", sessionId)
            .put("fromDeviceId", deviceId)
            .put("targetDeviceId", targetDeviceId)
            .put("messageId", UUID.randomUUID().toString())
            .put("timestamp", java.time.Instant.now().toString())
            .put("payload", payload)
        webSocket?.send(env.toString())
    }

    fun disconnect() {
        webSocket?.close(1000, "client_disconnect")
        webSocket = null
    }

    private fun postJson(path: String, json: JSONObject): JSONObject {
        val token = accessTokenProvider() ?: error("Missing access token")
        val req = Request.Builder()
            .url("${baseUrl.trimEnd('/')}$path")
            .addHeader("Authorization", "Bearer $token")
            .post(json.toString().toRequestBody("application/json".toMediaType()))
            .build()
        http.newCall(req).execute().use { resp ->
            val raw = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) {
                error("HTTP ${resp.code}: $raw")
            }
            return if (raw.isBlank()) JSONObject() else JSONObject(raw)
        }
    }
}
