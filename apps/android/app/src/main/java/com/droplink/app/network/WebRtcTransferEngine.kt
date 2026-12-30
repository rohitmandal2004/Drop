package com.droplink.app.network

import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import androidx.documentfile.provider.DocumentFile
import com.droplink.app.protocol.DropLinkProtocol
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import java.io.OutputStream
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.time.Instant
import java.util.UUID

class WebRtcTransferEngine(
    private val context: Context,
    private val signaling: DropLinkSignalingClient
) {
    private val factory: PeerConnectionFactory
    private var peerConnection: PeerConnection? = null
    private var dataChannel: DataChannel? = null
    private var activeSessionId: String? = null
    private var remoteDeviceId: String? = null
    private var destinationTreeUri: Uri? = null

    private var activeReceiveStream: OutputStream? = null
    private var activeReceiveDigest: MessageDigest? = null
    private var activeReceiveFileSize: Long = 0L
    private var activeReceiveBytes: Long = 0L
    private var activeChunkSize: Int = DropLinkProtocol.DEFAULT_CHUNK_SIZE

    var onProgress: ((Long, Long) -> Unit)? = null
    var onStatusMessage: ((String) -> Unit)? = null

    init {
        PeerConnectionFactory.initialize(
            PeerConnectionFactory.InitializationOptions.builder(context).createInitializationOptions()
        )
        factory = PeerConnectionFactory.builder().createPeerConnectionFactory()
    }

    fun setSaveDirectoryTree(treeUri: Uri) {
        destinationTreeUri = treeUri
    }

    fun createPeerConnection(
        sessionId: String,
        targetDeviceId: String,
        iceServers: List<PeerConnection.IceServer>,
        initiator: Boolean
    ) {
        activeSessionId = sessionId
        remoteDeviceId = targetDeviceId

        val rtcConfig = PeerConnection.RTCConfiguration(iceServers)
        peerConnection = factory.createPeerConnection(
            rtcConfig,
            object : PeerConnection.Observer {
                override fun onIceCandidate(candidate: IceCandidate) {
                    val payload = JSONObject().put(
                        "candidate",
                        JSONObject()
                            .put("sdpMid", candidate.sdpMid)
                            .put("sdpMLineIndex", candidate.sdpMLineIndex)
                            .put("candidate", candidate.sdp)
                    )
                    signaling.sendSignal("ice_candidate", activeSessionId, remoteDeviceId, payload)
                }

                override fun onDataChannel(dc: DataChannel) {
                    attachDataChannel(dc)
                }

                override fun onIceConnectionChange(state: PeerConnection.IceConnectionState?) {
                    onStatusMessage?.invoke("ICE state: $state")
                }

                override fun onSignalingChange(p0: PeerConnection.SignalingState?) {}
                override fun onIceConnectionReceivingChange(p0: Boolean) {}
                override fun onIceGatheringChange(p0: PeerConnection.IceGatheringState?) {}
                override fun onIceCandidatesRemoved(p0: Array<out IceCandidate>?) {}
                override fun onAddStream(p0: MediaStream?) {}
                override fun onRemoveStream(p0: MediaStream?) {}
                override fun onRenegotiationNeeded() {}
            }
        )

        if (initiator) {
            val init = DataChannel.Init().apply { ordered = true }
            peerConnection?.createDataChannel(DropLinkProtocol.DATA_CHANNEL_LABEL, init)?.let {
                attachDataChannel(it)
            }
            peerConnection?.createOffer(
                object : SimpleSdpObserver() {
                    override fun onCreateSuccess(desc: SessionDescription) {
                        peerConnection?.setLocalDescription(SimpleSdpObserver(), desc)
                        val payload = JSONObject()
                            .put("type", "offer")
                            .put("sdp", desc.description)
                        signaling.sendSignal("sdp_offer", activeSessionId, remoteDeviceId, payload)
                    }
                },
                MediaConstraints()
            )
        }
    }

    fun handleSignal(envelope: JSONObject) {
        val type = envelope.optString("type")
        val payload = envelope.optJSONObject("payload") ?: return
        when (type) {
            "sdp_offer" -> {
                val sdp = SessionDescription(SessionDescription.Type.OFFER, payload.getString("sdp"))
                peerConnection?.setRemoteDescription(SimpleSdpObserver(), sdp)
                peerConnection?.createAnswer(
                    object : SimpleSdpObserver() {
                        override fun onCreateSuccess(desc: SessionDescription) {
                            peerConnection?.setLocalDescription(SimpleSdpObserver(), desc)
                            val ans = JSONObject()
                                .put("type", "answer")
                                .put("sdp", desc.description)
                            signaling.sendSignal("sdp_answer", activeSessionId, remoteDeviceId, ans)
                        }
                    },
                    MediaConstraints()
                )
            }

            "sdp_answer" -> {
                val sdp = SessionDescription(SessionDescription.Type.ANSWER, payload.getString("sdp"))
                peerConnection?.setRemoteDescription(SimpleSdpObserver(), sdp)
            }

            "ice_candidate" -> {
                val cand = payload.optJSONObject("candidate") ?: return
                peerConnection?.addIceCandidate(
                    IceCandidate(
                        cand.optString("sdpMid"),
                        cand.optInt("sdpMLineIndex"),
                        cand.getString("candidate")
                    )
                )
            }
        }
    }

    suspend fun streamUriOverDataChannel(
        uri: Uri,
        localDeviceId: String
    ) = withContext(Dispatchers.IO) {
        val channel = dataChannel ?: error("WebRTC DataChannel is not open")
        val resolver = context.contentResolver
        val (name, sizeBytes) = queryUriMetadata(resolver, uri)
        val transferId = UUID.randomUUID()
        val fileId = UUID.randomUUID()
        val chunkSize = minOf(DropLinkProtocol.DEFAULT_CHUNK_SIZE, 240 * 1024)
        val totalChunks = if (sizeBytes == 0L) 0 else ((sizeBytes + chunkSize - 1) / chunkSize).toInt()

        val initJson = JSONObject()
            .put("version", 1)
            .put("type", "transfer_init")
            .put("transferId", transferId.toString())
            .put("sessionId", activeSessionId ?: UUID.randomUUID().toString())
            .put("senderDeviceId", localDeviceId)
            .put("receiverDeviceId", remoteDeviceId ?: localDeviceId)
            .put("chunkSize", chunkSize)
            .put("maxInFlight", DropLinkProtocol.DEFAULT_MAX_IN_FLIGHT)
            .put("totalFiles", 1)
            .put("totalBytes", sizeBytes)
            .put("resumeFromManifest", false)
            .put("timestamp", Instant.now().toString())
        channel.send(
            DataChannel.Buffer(
                ByteBuffer.wrap(
                    DropLinkProtocol.encodeControlFrame(
                        DropLinkProtocol.MsgType.TRANSFER_INIT,
                        initJson.toString()
                    )
                ),
                true
            )
        )

        val metaJson = JSONObject()
            .put("version", 1)
            .put("type", "file_metadata")
            .put("transferId", transferId.toString())
            .put("fileId", fileId.toString())
            .put("fileIndex", 0)
            .put("name", name)
            .put("mimeType", resolver.getType(uri) ?: "application/octet-stream")
            .put("sizeBytes", sizeBytes)
            .put("totalChunks", totalChunks)
            .put("timestamp", Instant.now().toString())
        channel.send(
            DataChannel.Buffer(
                ByteBuffer.wrap(
                    DropLinkProtocol.encodeControlFrame(
                        DropLinkProtocol.MsgType.FILE_METADATA,
                        metaJson.toString()
                    )
                ),
                true
            )
        )

        val digest = MessageDigest.getInstance("SHA-256")
        val buf = ByteArray(chunkSize)
        var chunkIndex = 0
        var offset = 0L

        resolver.openInputStream(uri)?.use { input ->
            while (true) {
                val read = input.read(buf)
                if (read <= 0) break
                val slice = if (read == buf.size) buf else buf.copyOf(read)
                digest.update(slice)
                val frame = DropLinkProtocol.encodeChunkFrame(
                    transferId = transferId,
                    fileId = fileId,
                    chunkIndex = chunkIndex,
                    byteOffset = offset,
                    data = slice
                )
                while (channel.bufferedAmount() > chunkSize * 8L) {
                    Thread.sleep(15)
                }
                channel.send(DataChannel.Buffer(ByteBuffer.wrap(frame), true))
                chunkIndex++
                offset += read
                onProgress?.invoke(offset, sizeBytes)
            }
        }

        val shaHex = digest.digest().joinToString("") { "%02x".format(it) }
        val integrityJson = JSONObject()
            .put("version", 1)
            .put("type", "integrity_check")
            .put("transferId", transferId.toString())
            .put("fileId", fileId.toString())
            .put("sha256", shaHex)
            .put("timestamp", Instant.now().toString())
        channel.send(
            DataChannel.Buffer(
                ByteBuffer.wrap(
                    DropLinkProtocol.encodeControlFrame(
                        DropLinkProtocol.MsgType.INTEGRITY_CHECK,
                        integrityJson.toString()
                    )
                ),
                true
            )
        )
    }

    private fun attachDataChannel(dc: DataChannel) {
        dataChannel = dc
        dc.registerObserver(
            object : DataChannel.Observer {
                override fun onBufferedAmountChange(previousAmount: Long) {}

                override fun onStateChange() {
                    onStatusMessage?.invoke("DataChannel: ${dc.state()}")
                }

                override fun onMessage(buffer: DataChannel.Buffer) {
                    val bytes = ByteArray(buffer.data.remaining())
                    buffer.data.get(bytes)
                    handleIncomingFrame(bytes)
                }
            }
        )
    }

    private fun handleIncomingFrame(raw: ByteArray) {
        val decoded = DropLinkProtocol.decodeFrame(raw)
        when (decoded) {
            is DropLinkProtocol.DecodedFrame.Control -> {
                val json = JSONObject(decoded.json)
                when (decoded.type) {
                    DropLinkProtocol.MsgType.TRANSFER_INIT -> {
                        activeChunkSize = json.optInt("chunkSize", DropLinkProtocol.DEFAULT_CHUNK_SIZE)
                    }

                    DropLinkProtocol.MsgType.FILE_METADATA -> {
                        val name = json.getString("name").substringAfterLast('/').substringAfterLast('\\')
                        activeReceiveFileSize = json.getLong("sizeBytes")
                        activeReceiveBytes = 0L
                        activeReceiveDigest = MessageDigest.getInstance("SHA-256")
                        val tree = destinationTreeUri
                        if (tree != null) {
                            val dir = DocumentFile.fromTreeUri(context, tree)
                            val target = dir?.createFile(
                                json.optString("mimeType", "application/octet-stream"),
                                name
                            )
                            activeReceiveStream = target?.uri?.let {
                                context.contentResolver.openOutputStream(it)
                            }
                        }
                    }

                    DropLinkProtocol.MsgType.INTEGRITY_CHECK -> {
                        val expected = json.getString("sha256")
                        val actual = activeReceiveDigest?.digest()?.joinToString("") { "%02x".format(it) } ?: ""
                        activeReceiveStream?.flush()
                        activeReceiveStream?.close()
                        activeReceiveStream = null
                        val verified = expected.equals(actual, ignoreCase = true)
                        onStatusMessage?.invoke(
                            if (verified) "File received and SHA-256 verified" else "SHA-256 mismatch"
                        )
                    }

                    else -> {}
                }
            }

            is DropLinkProtocol.DecodedFrame.Chunk -> {
                val chunk = decoded.chunk
                if (!DropLinkProtocol.validateChunkBoundaries(
                        chunk.chunkIndex,
                        chunk.byteOffset,
                        chunk.data.size,
                        activeReceiveFileSize,
                        activeChunkSize
                    )
                ) {
                    error("Invalid incoming chunk boundaries")
                }
                activeReceiveStream?.write(chunk.data)
                activeReceiveDigest?.update(chunk.data)
                activeReceiveBytes += chunk.data.size
                onProgress?.invoke(activeReceiveBytes, activeReceiveFileSize)
            }
        }
    }

    private fun queryUriMetadata(resolver: ContentResolver, uri: Uri): Pair<String, Long> {
        var name = "shared_file"
        var size = 0L
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)
            ?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (nameIdx >= 0) name = cursor.getString(nameIdx) ?: name
                    if (sizeIdx >= 0) size = cursor.getLong(sizeIdx)
                }
            }
        return name to size
    }

    fun close() {
        dataChannel?.close()
        peerConnection?.close()
    }

    private open class SimpleSdpObserver : SdpObserver {
        override fun onCreateSuccess(desc: SessionDescription) {}
        override fun onSetSuccess() {}
        override fun onCreateFailure(error: String?) {}
        override fun onSetFailure(error: String?) {}
    }
}
