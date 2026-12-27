package com.margelo.nitro.app.t3uikit

import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.content.Context
import android.content.res.Configuration
import android.database.ContentObserver
import android.graphics.Canvas
import android.graphics.Paint
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.view.View
import android.view.animation.LinearInterpolator
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Hardware-accelerated RenderThread Apple UIActivityIndicatorView radial daisy spinner:
 * draws 8 rounded spokes with graduated opacity rotated smoothly on the GPU RenderThread at
 * 60/90/120fps without per-frame software redraws.
 */
internal class SmoothSpinnerView(
  context: Context,
  private val strokeColor: Int,
) : View(context) {
  private val density = resources.displayMetrics.density
  private val baseRgb = strokeColor and 0x00FFFFFF
  private val baseAlpha = (strokeColor ushr 24) and 0xFF
  private val paint =
    Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeCap = Paint.Cap.ROUND
    }
  private var attached = false
  private var animator: ObjectAnimator? = null

  private val animatorScaleObserver =
    object : ContentObserver(Handler(Looper.getMainLooper())) {
      override fun onChange(selfChange: Boolean) = updateRunning()
    }

  private fun reduceMotionEnabled(): Boolean {
    val scale =
      Settings.Global.getFloat(
        context.contentResolver,
        Settings.Global.ANIMATOR_DURATION_SCALE,
        1f,
      )
    return scale <= 0f
  }

  private fun stopAnimator() {
    animator?.cancel()
    animator = null
    if (rotation != 0f) rotation = 0f
    if (layerType != LAYER_TYPE_NONE) setLayerType(LAYER_TYPE_NONE, null)
  }

  private fun updateRunning() {
    val shouldRun = attached && visibility == VISIBLE && !reduceMotionEnabled()
    if (!shouldRun) {
      stopAnimator()
      return
    }
    if (animator?.isRunning == true) return
    stopAnimator()
    if (width > 0 && height > 0) {
      pivotX = width / 2f
      pivotY = height / 2f
    }
    setLayerType(LAYER_TYPE_HARDWARE, null)
    val startDeg = (SystemClock.uptimeMillis() % SPIN_DURATION_MS).toFloat() / SPIN_DURATION_MS * 360f
    rotation = startDeg
    animator =
      ObjectAnimator.ofFloat(this, ROTATION, startDeg, startDeg + 360f).apply {
        duration = SPIN_DURATION_MS
        repeatCount = ValueAnimator.INFINITE
        repeatMode = ValueAnimator.RESTART
        interpolator = LinearInterpolator()
        start()
      }
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    pivotX = w / 2f
    pivotY = h / 2f
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    attached = true
    context.contentResolver.registerContentObserver(
      Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE),
      false,
      animatorScaleObserver,
    )
    updateRunning()
  }

  override fun onDetachedFromWindow() {
    attached = false
    context.contentResolver.unregisterContentObserver(animatorScaleObserver)
    stopAnimator()
    super.onDetachedFromWindow()
  }

  override fun onVisibilityChanged(changedView: View, visibility: Int) {
    super.onVisibilityChanged(changedView, visibility)
    updateRunning()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val side = min(width.toFloat(), height.toFloat())
    if (side <= 0f) return
    val cx = width / 2f
    val cy = height / 2f
    val spokeWidth = max(1.4f * density, side * 0.105f)
    val outerR = side / 2f - spokeWidth / 2f - 0.5f * density
    val innerR = outerR * 0.46f
    if (outerR <= innerR) return
    paint.strokeWidth = spokeWidth
    for (i in 0 until SPOKE_COUNT) {
      // Spoke 0 is brightest (100%) trailing counterclockwise down to 22%.
      val fraction = (SPOKE_COUNT - i).toFloat() / SPOKE_COUNT.toFloat()
      val alphaFactor = 0.22f + 0.78f * fraction * fraction
      val a = (baseAlpha * alphaFactor).roundToInt().coerceIn(0, 255)
      paint.color = (a shl 24) or baseRgb
      val angle = Math.toRadians(-90.0 - i * (360.0 / SPOKE_COUNT))
      val cosA = cos(angle).toFloat()
      val sinA = sin(angle).toFloat()
      canvas.drawLine(
        cx + innerR * cosA,
        cy + innerR * sinA,
        cx + outerR * cosA,
        cy + outerR * sinA,
        paint,
      )
    }
  }

  companion object {
    private const val SPOKE_COUNT = 8
    private const val SPIN_DURATION_MS = 850L
  }
}

// Apple UIActivityIndicatorView radial daisy spinner in a muted tint.
class HybridActivityIndicatorView
private constructor(
  override val nativeState: ViewState,
) : HybridActivityIndicatorViewSpec(), NativeView, ViewOperations by nativeState {
  init {
    nativeState.bind(this)
  }

  companion object : HybridActivityIndicatorViewSpec.Companion {
    override fun constructor(): HybridActivityIndicatorView {
      val context = AndroidHost.context
      val dark =
        context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK ==
          Configuration.UI_MODE_NIGHT_YES
      val muted = if (dark) 0xFF8E8E93.toInt() else 0xFF71717B.toInt()
      val view = SmoothSpinnerView(context, muted)
      return HybridActivityIndicatorView(ViewState(view))
    }
  }
}
