package com.droplink.app.protocol

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.zip.CRC32

object DropLinkProtocol {
    const val PROTOCOL_VERSION: Byte = 1
    const val MAGIC_0: Byte = 0x44 // 'D'
    const val MAGIC_1: Byte = 0x4C // 'L'
    const val FRAME_HEADER_BYTES = 16
    const val CHUNK_SUBHEADER_BYTES = 64
    const val DEFAULT_CHUNK_SIZE = 256 * 1024
    const val DEFAULT_MAX_IN_FLIGHT = 8
    const val MAX_CHUNK_SIZE = 1024 * 1024
    const val DATA_CHANNEL_LABEL = "droplink-transfer-v1"

    enum class MsgType(val code: Byte) {
        TRANSFER_INIT(0x01),
        FILE_METADATA(0x02),
        CHUNK(0x03),
        CHUNK_ACK(0x04),
        TRANSFER_PAUSE(0x05),
        TRANSFER_RESUME(0x06),
        TRANSFER_CANCEL(0x07),
        TRANSFER_COMPLETE(0x08),
        TRANSFER_ERROR(0x09),
        INTEGRITY_CHECK(0x0A);

        companion object {
            fun fromCode(code: Byte): MsgType? = entries.firstOrNull { it.code == code }
        }
    }

    data class DecodedChunk(
        val transferId: UUID,
        val fileId: UUID,
        val chunkIndex: Int,
        val byteOffset: Long,
        val data: ByteArray
    )

    sealed interface DecodedFrame {
        data class Control(val type: MsgType, val json: String) : DecodedFrame
        data class Chunk(val chunk: DecodedChunk) : DecodedFrame
    }

    fun computeCrc32(data: ByteArray): Long {
        val crc = CRC32()
        crc.update(data)
        return crc.value
    }

    fun uuidToBytes(uuid: UUID): ByteArray {
        val buf = ByteBuffer.allocate(16).order(ByteOrder.BIG_ENDIAN)
        buf.putLong(uuid.mostSignificantBits)
        buf.putLong(uuid.leastSignificantBits)
        return buf.array()
    }

    fun bytesToUuid(bytes: ByteArray, offset: Int): UUID {
        val buf = ByteBuffer.wrap(bytes, offset, 16).order(ByteOrder.BIG_ENDIAN)
        return UUID(buf.long, buf.long)
    }

    fun encodeControlFrame(type: MsgType, json: String, sequence: Int = 0): ByteArray {
        val payload = json.toByteArray(StandardCharsets.UTF_8)
        val buf = ByteBuffer.allocate(FRAME_HEADER_BYTES + payload.size).order(ByteOrder.BIG_ENDIAN)
        buf.put(MAGIC_0)
        buf.put(MAGIC_1)
        buf.put(PROTOCOL_VERSION)
        buf.put(type.code)
        buf.putInt(payload.size)
        buf.putInt(0)
        buf.putInt(sequence)
        buf.put(payload)
        return buf.array()
    }

    fun encodeChunkFrame(
        transferId: UUID,
        fileId: UUID,
        chunkIndex: Int,
        byteOffset: Long,
        data: ByteArray
    ): ByteArray {
        require(data.size <= MAX_CHUNK_SIZE) { "Chunk exceeds MAX_CHUNK_SIZE" }
        val payloadLength = CHUNK_SUBHEADER_BYTES + data.size
        val buf = ByteBuffer.allocate(FRAME_HEADER_BYTES + payloadLength).order(ByteOrder.BIG_ENDIAN)

        buf.put(MAGIC_0)
        buf.put(MAGIC_1)
        buf.put(PROTOCOL_VERSION)
        buf.put(MsgType.CHUNK.code)
        buf.putInt(payloadLength)
        buf.putInt(0)
        buf.putInt(chunkIndex)

        buf.put(uuidToBytes(transferId))
        buf.put(uuidToBytes(fileId))
        buf.putInt(chunkIndex)
        buf.putLong(byteOffset)
        buf.putInt(data.size)
        buf.putInt(computeCrc32(data).toInt())
        buf.put(ByteArray(12)) // reserved 52..63
        buf.put(data)

        return buf.array()
    }

    fun decodeFrame(raw: ByteArray): DecodedFrame {
        require(raw.size >= FRAME_HEADER_BYTES) { "Frame too short" }
        val buf = ByteBuffer.wrap(raw).order(ByteOrder.BIG_ENDIAN)
        val m0 = buf.get()
        val m1 = buf.get()
        require(m0 == MAGIC_0 && m1 == MAGIC_1) { "Invalid DropLink frame magic" }

        val version = buf.get()
        require(version == PROTOCOL_VERSION) { "Unsupported protocol version: $version" }

        val msgType = MsgType.fromCode(buf.get())
            ?: throw IllegalArgumentException("Unknown message type code")
        val payloadLength = buf.int
        buf.int // flags
        buf.int // sequence

        require(FRAME_HEADER_BYTES + payloadLength == raw.size) { "Frame length mismatch" }

        if (msgType == MsgType.CHUNK) {
            require(payloadLength >= CHUNK_SUBHEADER_BYTES) { "Missing chunk subheader" }
            val transferId = bytesToUuid(raw, FRAME_HEADER_BYTES)
            val fileId = bytesToUuid(raw, FRAME_HEADER_BYTES + 16)
            buf.position(FRAME_HEADER_BYTES + 32)
            val chunkIndex = buf.int
            val byteOffset = buf.long
            val chunkLength = buf.int
            val declaredCrc = buf.int.toLong() and 0xFFFFFFFFL

            require(chunkLength in 1..MAX_CHUNK_SIZE) { "Invalid chunk length: $chunkLength" }
            require(CHUNK_SUBHEADER_BYTES + chunkLength == payloadLength) { "Subheader length mismatch" }

            val dataStart = FRAME_HEADER_BYTES + CHUNK_SUBHEADER_BYTES
            val data = raw.copyOfRange(dataStart, dataStart + chunkLength)
            val actualCrc = computeCrc32(data)
            require(actualCrc == declaredCrc) { "Chunk $chunkIndex CRC32 mismatch" }

            return DecodedFrame.Chunk(
                DecodedChunk(
                    transferId = transferId,
                    fileId = fileId,
                    chunkIndex = chunkIndex,
                    byteOffset = byteOffset,
                    data = data
                )
            )
        }

        val jsonBytes = raw.copyOfRange(FRAME_HEADER_BYTES, raw.size)
        return DecodedFrame.Control(msgType, String(jsonBytes, StandardCharsets.UTF_8))
    }

    fun validateChunkBoundaries(
        chunkIndex: Int,
        byteOffset: Long,
        chunkLength: Int,
        fileSizeBytes: Long,
        chunkSize: Int
    ): Boolean {
        if (fileSizeBytes < 0 || chunkSize <= 0 || chunkIndex < 0) return false
        val totalChunks = if (fileSizeBytes == 0L) 0 else ((fileSizeBytes + chunkSize - 1) / chunkSize).toInt()
        if (chunkIndex >= totalChunks) return false
        val expectedOffset = chunkIndex.toLong() * chunkSize.toLong()
        if (byteOffset != expectedOffset) return false
        val expectedLen = if (chunkIndex == totalChunks - 1) {
            (fileSizeBytes - expectedOffset).toInt()
        } else {
            chunkSize
        }
        return chunkLength == expectedLen && byteOffset + chunkLength <= fileSizeBytes
    }
}
