package com.chanakya.sattle.bill

import android.graphics.Bitmap
import com.google.mlkit.vision.barcode.BarcodeScanner
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/** Google Play services' finder of QR codes, and of no other kind. */
internal fun qrFinder(): BarcodeScanner =
  BarcodeScanning.getClient(BarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build())

/**
 * What each QR code on a picture says. Nothing when there's none, and nothing when looking for one fails: the words of
 * a bill are still worth having.
 */
internal suspend fun BarcodeScanner.codes(picture: Bitmap): List<String> = try {
  process(InputImage.fromBitmap(picture, 0)).await().mapNotNull { it.rawValue }
} catch (e: Exception) {
  // Being told to stop comes as an exception too, and isn't one to carry on from.
  currentCoroutineContext().ensureActive()
  emptyList()
}
