package uy.timbre.ui

import android.content.Context
import android.content.Intent
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintDocumentInfo
import android.print.PrintManager
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import androidx.core.content.FileProvider
import androidx.core.content.getSystemService
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.common.BitMatrix
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import java.io.File
import java.io.OutputStream
import uy.timbre.data.Household

/** Cartel para la puerta en PDF, A6 o A5 (SPECS 8.8). */
object QrPoster {
    // En puntos (1/72 de pulgada).
    private val A6 = 298 to 420
    private val A5 = 420 to 595

    /** Corrección media: el cartel puede ensuciarse o rayarse. */
    fun matrix(text: String): BitMatrix =
        QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 0, 0, mapOf(EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.Q, EncodeHintType.MARGIN to 0))

    fun write(h: Household, small: Boolean, out: OutputStream) {
        val (w, height) = if (small) A6 else A5
        val doc = PdfDocument()
        try {
            val page = doc.startPage(PdfDocument.PageInfo.Builder(w, height, 1).create())
            draw(page.canvas, w.toFloat(), height.toFloat(), h)
            doc.finishPage(page)
            doc.writeTo(out)
        } finally {
            doc.close()
        }
    }

    private fun draw(c: Canvas, w: Float, h: Float, home: Household) {
        val unit = w / 298f
        val margin = 24 * unit
        fun text(value: String, size: Float, top: Float, bold: Boolean = false, maxLines: Int = 3): Float {
            val paint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.BLACK
                textSize = size * unit
                typeface = Typeface.create(Typeface.SANS_SERIF, if (bold) Typeface.BOLD else Typeface.NORMAL)
            }
            val layout = StaticLayout.Builder.obtain(value, 0, value.length, paint, (w - 2 * margin).toInt())
                .setAlignment(Layout.Alignment.ALIGN_CENTER).setMaxLines(maxLines).setEllipsize(android.text.TextUtils.TruncateAt.END).build()
            c.save()
            c.translate(margin, top)
            layout.draw(c)
            c.restore()
            return top + layout.height
        }
        var y = text("Escaneá para tocar el timbre", 21f, margin, bold = true) + 14 * unit
        val m = matrix(home.qrUrl!!)
        val size = 210 * unit
        val cell = size / m.width
        val left = (w - size) / 2
        val black = Paint().apply { color = Color.BLACK }
        for (row in 0 until m.height) for (col in 0 until m.width) {
            if (m[col, row]) c.drawRect(left + col * cell, y + row * cell, left + (col + 1) * cell + 0.05f, y + (row + 1) * cell + 0.05f, black)
        }
        y += size + 14 * unit
        y = text(home.address, 14f, y, bold = true, maxLines = 2) + 6 * unit
        home.qrShortUrl?.let { text(it.removePrefix("https://").removePrefix("http://"), 10f, y, maxLines = 1) }
    }

    fun share(context: Context, h: Household, small: Boolean) {
        val file = File(context.cacheDir, "qr/timbre-qr.pdf").apply { parentFile!!.mkdirs() }
        file.outputStream().use { write(h, small, it) }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", file)
        val send = Intent(Intent.ACTION_SEND).setType("application/pdf").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        send.clipData = android.content.ClipData.newRawUri(null, uri)
        context.startActivity(Intent.createChooser(send, null))
    }

    fun print(context: Context, h: Household, small: Boolean) {
        val adapter = object : PrintDocumentAdapter() {
            override fun onLayout(old: PrintAttributes?, new: PrintAttributes, signal: CancellationSignal, callback: LayoutResultCallback, extras: Bundle?) {
                if (signal.isCanceled) return callback.onLayoutCancelled()
                callback.onLayoutFinished(PrintDocumentInfo.Builder("timbre-qr.pdf").setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT).setPageCount(1).build(), false)
            }

            override fun onWrite(pages: Array<out PageRange>, target: ParcelFileDescriptor, signal: CancellationSignal, callback: WriteResultCallback) {
                try {
                    ParcelFileDescriptor.AutoCloseOutputStream(target).use { write(h, small, it) }
                    callback.onWriteFinished(arrayOf(PageRange.ALL_PAGES))
                } catch (e: java.io.IOException) {
                    callback.onWriteFailed("No se pudo generar el PDF")
                }
            }
        }
        val size = if (small) PrintAttributes.MediaSize.ISO_A6 else PrintAttributes.MediaSize.ISO_A5
        context.getSystemService<PrintManager>()!!.print("QR del timbre", adapter, PrintAttributes.Builder().setMediaSize(size).build())
    }
}
