package com.droplink.app

import com.droplink.app.protocol.DropLinkProtocol
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.UUID

class DropLinkProtocolTest {
    @Test
    fun roundTripsChunkFrameWithCrc32() {
        val transferId = UUID.fromString("11111111-1111-4111-8111-111111111111")
        val fileId = UUID.fromString("22222222-2222-4222-8222-222222222222")
        val payload = ByteArray(1024) { (it * 7).toByte() }

        val encoded = DropLinkProtocol.encodeChunkFrame(
            transferId = transferId,
            fileId = fileId,
            chunkIndex = 2,
            byteOffset = 2L * DropLinkProtocol.DEFAULT_CHUNK_SIZE,
            data = payload
        )

        val decoded = DropLinkProtocol.decodeFrame(encoded) as DropLinkProtocol.DecodedFrame.Chunk
        assertEquals(transferId, decoded.chunk.transferId)
        assertEquals(fileId, decoded.chunk.fileId)
        assertEquals(2, decoded.chunk.chunkIndex)
        assertArrayEquals(payload, decoded.chunk.data)
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsCorruptedChunkBytes() {
        val frame = DropLinkProtocol.encodeChunkFrame(
            transferId = UUID.randomUUID(),
            fileId = UUID.randomUUID(),
            chunkIndex = 0,
            byteOffset = 0L,
            data = byteArrayOf(1, 2, 3, 4)
        )
        frame[frame.lastIndex] = (frame[frame.lastIndex].toInt() xor 0xFF).toByte()
        DropLinkProtocol.decodeFrame(frame)
    }

    @Test
    fun validatesChunkBoundariesStrictly() {
        assertTrue(
            DropLinkProtocol.validateChunkBoundaries(
                chunkIndex = 0,
                byteOffset = 0L,
                chunkLength = 256 * 1024,
                fileSizeBytes = 300_000L,
                chunkSize = 256 * 1024
            )
        )
        assertFalse(
            DropLinkProtocol.validateChunkBoundaries(
                chunkIndex = 1,
                byteOffset = 100L,
                chunkLength = 37_856,
                fileSizeBytes = 300_000L,
                chunkSize = 256 * 1024
            )
        )
    }
}
