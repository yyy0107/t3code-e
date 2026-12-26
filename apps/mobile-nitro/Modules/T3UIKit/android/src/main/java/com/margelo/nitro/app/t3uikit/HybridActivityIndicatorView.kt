package com.margelo.nitro.app.t3uikit

import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.content.Context
import android.content.res.Configuration
import android.database.ContentObserver
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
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
import kotlin.math.max
import kotlin.math.min

/**
 * Hardware-accelerated RenderThread circular spinner replacing Android's ProgressBar so loading
 * indicators stay smooth at 60/90/120fps across ROMs without stepped drawables or per-frame redraws.
 */
internal class SmoothSpinnerView(
  context: Context,
  private val strokeColor: Int,
) : View(context) {
  private val density = resources.displayMetrics.density
  private val arcBounds = RectF()
  private val paint =
    Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeCap = Paint.Cap.ROUND
      color = strokeColor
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
    val strokeWidth = max(1.6f * density, side * 0.11f)
    val radius = (side - strokeWidth) / 2f - density * 0.5f
    if (radius <= 0f) return
    val cx = width / 2f
    val cy = height / 2f
    paint.strokeWidth = strokeWidth
    arcBounds.set(cx - radius, cy - radius, cx + radius, cy + radius)
    canvas.drawArc(arcBounds, -90f, 270f, false, paint)
  }

  companion object {
    private const val SPIN_DURATION_MS = 850L
  }
}

// Smooth RenderThread indeterminate circular spinner in a muted tint.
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
      // apps/mobile's spinners are icon-muted (#71717b / #818181), not Material's primary.
      val muted = if (dark) 0xFF818181.toInt() else 0xFF71717B.toInt()
      val view = SmoothSpinnerView(context, muted)
      return HybridActivityIndicatorView(ViewState(view))
    }
  }
}
