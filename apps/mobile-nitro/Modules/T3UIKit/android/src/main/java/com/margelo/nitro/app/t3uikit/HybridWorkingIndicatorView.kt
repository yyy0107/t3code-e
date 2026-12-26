package com.margelo.nitro.app.t3uikit

import android.animation.Animator
import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.content.Context
import android.database.ContentObserver
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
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
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

class HybridWorkingIndicatorView
private constructor(
  private val host: WorkingIndicatorHostView,
  override val nativeState: ViewState,
) : HybridWorkingIndicatorViewSpec(), NativeView, ViewOperations by nativeState {
  override var animation: String
    get() = host.animationKind
    set(value) {
      host.animationKind = value
    }

  override var size: Double
    get() = host.sizeDp.toDouble()
    set(value) {
      host.sizeDp = value.toFloat()
    }

  override var color: String
    get() = host.colorString
    set(value) {
      host.colorString = value
    }

  init {
    nativeState.bind(this)
  }

  companion object : HybridWorkingIndicatorViewSpec.Companion {
    override fun constructor(): HybridWorkingIndicatorView {
      val host = WorkingIndicatorHostView(AndroidHost.context)
      return HybridWorkingIndicatorView(host, ViewState(host))
    }
  }
}

/**
 * Hardware-accelerated 60/90/120fps working indicator.
 *
 * For rotational modes (`spinner`, `dashed`), the vector shape is drawn once into a hardware layer
 * and rotated via `View.ROTATION` on Android's RenderThread with zero per-frame `invalidate()`
 * calls. All modes derive phase from `SystemClock.uptimeMillis()` so RecyclerView row rebinds or
 * detach/reattach cycles never snap the animation back to 0°.
 */
private class WorkingIndicatorHostView(context: Context) : View(context) {
  private val density = resources.displayMetrics.density
  private val strokePaint =
    Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeCap = Paint.Cap.ROUND
    }
  private val fillPaint =
    Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.FILL
    }
  private val arcBounds = RectF()
  private val barRect = RectF()

  private var resolvedColor: Int = Color.parseColor("#0284c7")
  private var dashRadius: Float = -1f
  private var dashEffect: DashPathEffect? = null
  private var phase: Float = 0f
  private var attached: Boolean = false
  private var animator: Animator? = null
  private var activeMode: String = ""

  private val animatorScaleObserver =
    object : ContentObserver(Handler(Looper.getMainLooper())) {
      override fun onChange(selfChange: Boolean) = updateRunning()
    }

  var animationKind: String = "spinner"
    set(value) {
      if (field == value) return
      field = value
      updateRunning()
      invalidate()
    }

  var sizeDp: Float = 13f
    set(value) {
      if (field == value) return
      field = value
      dashRadius = -1f
      invalidate()
    }

  var colorString: String = ""
    set(value) {
      if (field == value) return
      field = value
      resolvedColor = HybridComposerEditorView.parseColor(value) ?: Color.parseColor("#0284c7")
      invalidate()
    }

  private fun durationFor(kind: String): Long =
    when (kind) {
      "spinner" -> 850L
      "dashed" -> 1800L
      "pulse" -> 1400L
      "dots" -> 1100L
      "bars" -> 950L
      else -> 0L
    }

  private fun usesHardwareRotation(kind: String): Boolean = kind == "spinner" || kind == "dashed"

  private fun currentWallPhase(duration: Long): Float {
    if (duration <= 0L) return 0f
    return (SystemClock.uptimeMillis() % duration).toFloat() / duration.toFloat()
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
    activeMode = ""
    if (rotation != 0f) rotation = 0f
    if (layerType != LAYER_TYPE_NONE) setLayerType(LAYER_TYPE_NONE, null)
  }

  private fun updateRunning() {
    val kind = animationKind
    val duration = durationFor(kind)
    val shouldRun =
      attached && visibility == VISIBLE && duration > 0L && !reduceMotionEnabled()
    val current = animator
    if (!shouldRun) {
      if (current != null || activeMode.isNotEmpty()) {
        stopAnimator()
        invalidate()
      }
      return
    }
    if (current != null && activeMode == kind && current.isRunning) return
    stopAnimator()
    activeMode = kind
    if (usesHardwareRotation(kind)) {
      if (width > 0 && height > 0) {
        pivotX = width / 2f
        pivotY = height / 2f
      }
      setLayerType(LAYER_TYPE_HARDWARE, null)
      val startDeg = currentWallPhase(duration) * 360f
      rotation = startDeg
      animator =
        ObjectAnimator.ofFloat(this, ROTATION, startDeg, startDeg + 360f).apply {
          this.duration = duration
          repeatCount = ValueAnimator.INFINITE
          repeatMode = ValueAnimator.RESTART
          interpolator = LinearInterpolator()
          start()
        }
    } else {
      phase = currentWallPhase(duration)
      animator =
        ValueAnimator.ofFloat(0f, 1f).apply {
          this.duration = duration
          repeatCount = ValueAnimator.INFINITE
          interpolator = LinearInterpolator()
          addUpdateListener {
            phase = currentWallPhase(duration)
            invalidate()
          }
          start()
        }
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
    val side = min(width.toFloat(), height.toFloat()).let {
      if (it > 0f) it else sizeDp * density
    }
    if (side <= 0f) return
    val cx = width / 2f
    val cy = height / 2f
    val animating = animator != null
    val baseAlpha = Color.alpha(resolvedColor)

    when (animationKind) {
      "spinner" -> {
        val strokeWidth = max(1.4f * density, side * 0.14f)
        val radius = (side - strokeWidth) / 2f
        strokePaint.color = resolvedColor
        strokePaint.strokeWidth = strokeWidth
        strokePaint.pathEffect = null
        arcBounds.set(cx - radius, cy - radius, cx + radius, cy + radius)
        canvas.drawArc(arcBounds, -90f, 270f, false, strokePaint)
      }

      "dashed", "none" -> {
        val strokeWidth = max(1.4f * density, side * 0.14f)
        val radius = (side - strokeWidth) / 2f
        if (dashRadius != radius || dashEffect == null) {
          dashRadius = radius
          val circumference = (2.0 * PI * radius).toFloat()
          val segment = circumference / 8f
          val dash = max(1f, segment * 0.44f)
          val gap = max(1f, segment - dash)
          dashEffect = DashPathEffect(floatArrayOf(dash, gap), 0f)
        }
        strokePaint.color = resolvedColor
        strokePaint.strokeWidth = strokeWidth
        strokePaint.pathEffect = dashEffect
        canvas.drawCircle(cx, cy, radius, strokePaint)
      }

      "pulse" -> {
        val dotRadius = max(2f * density, side * 0.21f)
        val haloBaseRadius = side * 0.36f
        val strokeWidth = max(1.25f * density, side * 0.11f)
        strokePaint.color = resolvedColor
        strokePaint.strokeWidth = strokeWidth
        strokePaint.pathEffect = null
        if (animating) {
          val t = min(1f, phase / 0.75f)
          val eased = 1f - (1f - t) * (1f - t) * (1f - t)
          val scale = 0.6f + 0.75f * eased
          strokePaint.alpha = (baseAlpha * (1f - t) * 0.85f).toInt()
          canvas.drawCircle(cx, cy, haloBaseRadius * scale, strokePaint)
        } else {
          strokePaint.alpha = (baseAlpha * 0.35f).toInt()
          canvas.drawCircle(cx, cy, haloBaseRadius, strokePaint)
        }
        fillPaint.color = resolvedColor
        canvas.drawCircle(cx, cy, dotRadius, fillPaint)
      }

      "dots" -> {
        val dotRadius = max(1.25f * density, side * 0.115f)
        val dotDiameter = dotRadius * 2f
        val gap = max(1.5f * density, side * 0.11f)
        val totalWidth = dotDiameter * 3f + gap * 2f
        val startX = cx - totalWidth / 2f + dotRadius
        val lift = max(2f * density, side * 0.18f)
        fillPaint.color = resolvedColor
        for (i in 0 until 3) {
          val wave = if (animating) staggeredWave(phase, i / 7.3f, 0.65f) else 0f
          fillPaint.alpha =
            if (animating) (baseAlpha * (0.4f + 0.6f * wave)).toInt()
            else (baseAlpha * 0.85f).toInt()
          val x = startX + i * (dotDiameter + gap)
          val y = cy - lift * wave
          canvas.drawCircle(x, y, dotRadius, fillPaint)
        }
      }

      "bars" -> {
        val barWidth = max(1.8f * density, side * 0.16f)
        val maxHeight = max(7f * density, side * 0.76f)
        val gap = max(1.6f * density, side * 0.14f)
        val totalWidth = barWidth * 3f + gap * 2f
        val startX = cx - totalWidth / 2f
        val corner = barWidth / 2f
        fillPaint.color = resolvedColor
        for (i in 0 until 3) {
          val wave = if (animating) smoothSineWave(phase, i * 0.17f) else 0.6f
          val h = maxHeight * (0.35f + 0.65f * wave)
          fillPaint.alpha =
            if (animating) (baseAlpha * (0.5f + 0.5f * wave)).toInt()
            else (baseAlpha * 0.85f).toInt()
          val left = startX + i * (barWidth + gap)
          val top = cy - h / 2f
          barRect.set(left, top, left + barWidth, top + h)
          canvas.drawRoundRect(barRect, corner, corner, fillPaint)
        }
      }
    }
  }

  private fun staggeredWave(progress: Float, offset: Float, window: Float): Float {
    val t = ((progress - offset) % 1f + 1f) % 1f
    if (t >= window) return 0f
    return sin((t / window) * PI).toFloat()
  }

  private fun smoothSineWave(progress: Float, offset: Float): Float {
    val t = ((progress - offset) % 1f + 1f) % 1f
    return ((1.0 - cos(t * 2.0 * PI)) * 0.5).toFloat()
  }
}
