package com.margelo.nitro.app.t3uikit

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.animation.PathInterpolator
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * Apple iOS 26 UISwitch implementation on Android:
 * sleek capsule track (no Material outline border), pure white pill thumb with subtle soft shadow
 * that widens slightly on press/drag, supports swipe-to-toggle, settles with spring physics, and
 * emits crisp haptic ticks.
 */
class HybridSwitchView
private constructor(
  override val nativeState: ViewState,
  private val control: AppleSwitchView,
) : HybridSwitchViewSpec(), NativeView, ViewOperations by nativeState {
  private var onChange: Callback<(value: Boolean) -> Unit>? = null
  private var isShowing = false
  private var colorsDirty = true

  override var value: Boolean = false
    set(value) {
      field = value
      if (control.checked == value) return
      isShowing = true
      control.setChecked(value, animate = control.isLaidOut)
      isShowing = false
    }

  override var disabled: Boolean = false
    set(value) {
      field = value
      control.isEnabled = !value
      control.alpha = if (value) DISABLED_ALPHA else 1f
    }

  override var handlesTouches: Boolean = true
    set(value) {
      field = value
      control.handlesTouches = value
      control.isClickable = value
      control.isFocusable = value
    }

  override var accessibilityTitle: String = ""
    set(value) {
      field = value
      control.contentDescription = value.ifEmpty { null }
    }

  override var trackColor: String = ""
    set(value) {
      field = value
      colorsDirty = true
    }

  override var thumbColor: String = ""
    set(value) {
      field = value
      colorsDirty = true
    }

  override var offTrackColor: String = ""
    set(value) {
      field = value
      colorsDirty = true
    }

  override var offThumbColor: String = ""
    set(value) {
      field = value
      colorsDirty = true
    }

  override var appearance: String = ""
    set(value) {
      if (field != value) {
        field = value
        colorsDirty = true
      }
    }

  init {
    nativeState.bind(this)
    control.onCheckedChange = { isChecked ->
      if (!isShowing) onChange?.callAndForget(isChecked)
    }
  }

  override fun setOnChange(listener: Callback<(value: Boolean) -> Unit>?) {
    onChange = listener
  }

  override fun afterUpdate() {
    nativeState.afterUpdate()
    if (!colorsDirty) return
    colorsDirty = false
    val dark = appearance == "dark"
    val onTrack = parseCssColor(trackColor) ?: 0xFF34C759.toInt()
    val offTrack = if (dark) 0x52787880 else 0x29787880
    val thumb = 0xFFFFFFFF.toInt()
    control.setColors(onTrack = onTrack, offTrack = offTrack, thumb = thumb, dark = dark)
  }

  internal class AppleSwitchView(context: Context) : View(context) {
    private val density = resources.displayMetrics.density
    private val touchSlop = ViewConfiguration.get(context).scaledTouchSlop
    private val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val thumbPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val shadowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val rimPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeWidth = 0.6f * density
    }
    private val trackRect = RectF()
    private val thumbRect = RectF()
    private val shadowRect = RectF()

    var handlesTouches = true
    var onCheckedChange: ((Boolean) -> Unit)? = null
    var checked: Boolean = false
      private set

    private var onTrackColor = 0xFF34C759.toInt()
    private var offTrackColor = 0x29787880
    private var thumbColor = Color.WHITE
    private var darkMode = false

    private var thumbPosition = 0f // 0f = off, 1f = on
    private var pressFraction = 0f // 0f = rest, 1f = stretched thumb while pressed
    private var posAnimator: ValueAnimator? = null
    private var pressAnimator: ValueAnimator? = null

    private var downX = 0f
    private var dragging = false
    private var dragStartPos = 0f

    init {
      isClickable = true
      isFocusable = true
    }

    fun setColors(onTrack: Int, offTrack: Int, thumb: Int, dark: Boolean) {
      onTrackColor = onTrack
      offTrackColor = offTrack
      thumbColor = thumb
      darkMode = dark
      invalidate()
    }

    fun setChecked(next: Boolean, animate: Boolean) {
      checked = next
      val target = if (next) 1f else 0f
      if (!animate) {
        posAnimator?.cancel()
        thumbPosition = target
        invalidate()
      } else {
        animatePositionTo(target)
      }
      sendAccessibilityEvent(AccessibilityEvent.TYPE_VIEW_CLICKED)
    }

    private fun animatePositionTo(target: Float) {
      posAnimator?.cancel()
      posAnimator = ValueAnimator.ofFloat(thumbPosition, target).apply {
        duration = 240L
        interpolator = APPLE_SPRING_EASE
        addUpdateListener {
          thumbPosition = it.animatedValue as Float
          invalidate()
        }
        start()
      }
    }

    private fun animatePressTo(target: Float) {
      pressAnimator?.cancel()
      pressAnimator = ValueAnimator.ofFloat(pressFraction, target).apply {
        duration = if (target > pressFraction) 110L else 190L
        interpolator = APPLE_SPRING_EASE
        addUpdateListener {
          pressFraction = it.animatedValue as Float
          invalidate()
        }
        start()
      }
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
      val defaultW = (54f * density).roundToInt()
      val defaultH = (30f * density).roundToInt()
      setMeasuredDimension(
        resolveSize(defaultW, widthMeasureSpec),
        resolveSize(defaultH, heightMeasureSpec),
      )
    }

    override fun onDraw(canvas: Canvas) {
      val w = width.toFloat()
      val h = height.toFloat()
      if (w <= 0f || h <= 0f) return

      val trackRadius = h / 2f
      trackRect.set(0f, 0f, w, h)
      trackPaint.color = blendArgb(offTrackColor, onTrackColor, thumbPosition)
      canvas.drawRoundRect(trackRect, trackRadius, trackRadius, trackPaint)

      val inset = 2.25f * density
      val thumbH = (h - 2f * inset).coerceAtLeast(1f)
      // iOS 26 pill thumb: slightly wider than a circle at rest and stretches softly when pressed.
      val restW = maxOf(thumbH, thumbH * 1.24f)
      val stretchW = restW + 5.5f * density * pressFraction
      val thumbW = stretchW.coerceAtMost(w - 2f * inset)
      val travel = (w - 2f * inset - thumbW).coerceAtLeast(0f)
      val left = inset + travel * thumbPosition
      val top = inset
      val thumbRadius = thumbH / 2f

      // Subtle layered iOS drop shadow under the white thumb.
      shadowRect.set(left, top + 1.2f * density, left + thumbW, top + thumbH + 1.8f * density)
      shadowPaint.color = if (darkMode) 0x38000000 else 0x22000000
      canvas.drawRoundRect(shadowRect, thumbRadius, thumbRadius, shadowPaint)

      thumbRect.set(left, top, left + thumbW, top + thumbH)
      thumbPaint.color = thumbColor
      canvas.drawRoundRect(thumbRect, thumbRadius, thumbRadius, thumbPaint)

      // Ultra-crisp subtle edge ring so the white thumb separates cleanly against light tracks.
      rimPaint.color = if (darkMode) 0x18FFFFFF else 0x10000000
      canvas.drawRoundRect(thumbRect, thumbRadius, thumbRadius, rimPaint)
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean =
      handlesTouches && super.dispatchTouchEvent(event)

    override fun onTouchEvent(event: MotionEvent): Boolean {
      if (!isEnabled || !handlesTouches) return false
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          downX = event.x
          dragging = false
          dragStartPos = thumbPosition
          animatePressTo(1f)
          parent?.requestDisallowInterceptTouchEvent(true)
          return true
        }
        MotionEvent.ACTION_MOVE -> {
          val dx = event.x - downX
          if (!dragging && abs(dx) > touchSlop * 0.6f) {
            dragging = true
            posAnimator?.cancel()
          }
          if (dragging) {
            val span = (width - height).toFloat().coerceAtLeast(1f)
            thumbPosition = (dragStartPos + dx / span).coerceIn(0f, 1f)
            invalidate()
          }
          return true
        }
        MotionEvent.ACTION_UP -> {
          parent?.requestDisallowInterceptTouchEvent(false)
          animatePressTo(0f)
          val next = if (dragging) thumbPosition >= 0.5f else !checked
          val changed = next != checked
          checked = next
          animatePositionTo(if (next) 1f else 0f)
          if (changed) {
            performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
            onCheckedChange?.invoke(next)
          }
          dragging = false
          performClick()
          return true
        }
        MotionEvent.ACTION_CANCEL -> {
          parent?.requestDisallowInterceptTouchEvent(false)
          animatePressTo(0f)
          animatePositionTo(if (checked) 1f else 0f)
          dragging = false
          return true
        }
      }
      return super.onTouchEvent(event)
    }

    override fun performClick(): Boolean = super.performClick()

    override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
      super.onInitializeAccessibilityNodeInfo(info)
      info.className = "android.widget.Switch"
      info.isCheckable = true
      info.isChecked = checked
    }

    override fun onDetachedFromWindow() {
      posAnimator?.cancel()
      pressAnimator?.cancel()
      super.onDetachedFromWindow()
    }

    private fun blendArgb(from: Int, to: Int, t: Float): Int {
      val f = t.coerceIn(0f, 1f)
      fun ch(shift: Int) =
        (((from ushr shift) and 0xFF) * (1f - f) + ((to ushr shift) and 0xFF) * f).roundToInt()
      return (ch(24) shl 24) or (ch(16) shl 16) or (ch(8) shl 8) or ch(0)
    }

    companion object {
      private val APPLE_SPRING_EASE = PathInterpolator(0.25f, 0.9f, 0.25f, 1f)
    }
  }

  companion object : HybridSwitchViewSpec.Companion {
    private const val DISABLED_ALPHA = 0.5f

    override fun constructor(): HybridSwitchView {
      val control = AppleSwitchView(AndroidHost.context)
      return HybridSwitchView(ViewState(control), control)
    }
  }
}
