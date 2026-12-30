package com.droplink.app.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

object DropLinkColors {
    val Background = Color(0xFF101210)
    val Secondary = Color(0xFF191D19)
    val Card = Color(0xFF202520)
    val Primary = Color(0xFFB8F36B)
    val Text = Color(0xFFF4F6F0)
    val Muted = Color(0xFF92998F)
    val Border = Color(0xFF303730)
    val Success = Color(0xFF75D69A)
    val Error = Color(0xFFFF7474)
}

private val DarkScheme = darkColorScheme(
    primary = DropLinkColors.Primary,
    onPrimary = DropLinkColors.Background,
    background = DropLinkColors.Background,
    onBackground = DropLinkColors.Text,
    surface = DropLinkColors.Secondary,
    onSurface = DropLinkColors.Text,
    surfaceVariant = DropLinkColors.Card,
    onSurfaceVariant = DropLinkColors.Muted,
    outline = DropLinkColors.Border,
    error = DropLinkColors.Error
)

@Composable
fun DropLinkTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = DarkScheme,
        content = content
    )
}
