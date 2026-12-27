package com.margelo.nitro.app.t3uikit

import android.animation.ValueAnimator
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.ViewGroup
import android.view.animation.PathInterpolator
import android.widget.LinearLayout
import android.widget.TextView
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Apple iOS 26 UISegmentedControl on Android:
 * translucent pill track, spring-animated sliding glass/white thumb with soft shadow & specular rim,
 * hairline dividers between unselected segments that fade around the thumb, and scrub-to-select
 * drag tracking with haptic ticks.
 */
class HybridSegmentedControlView
private constructor(
  override val nativeState: ViewState,
  private val container: AppleSegmentedLayout,
) : HybridSegmentedControlViewSpec(), NativeView, ViewOperations by nativeState {

  override var labels: Array<String> = emptyArray()
    set(value) {
      if (field.contentEquals(value)) return
      field = value
      labelsDirty = true
    }

  override var selectedIndex: Double = -1.0
    set(value) {
      if (field == value) return
      field = value
      selectionDirty = true
    }

  override var apportionsSegmentWidthsByContent: Boolean = false
    set(value) {
      if (field == value) return
      field = value
      labelsDirty = true
    }

  override var fontSize: Double = 14.0
    set(value) {
      if (field == value) return
      field = value
      styleDirty = true
    }

  override var trackColor: String = ""
    set(value) {
      if (field == value) return
      field = value
      styleDirty = true
    }

  override var selectedColor: String = ""
    set(value) {
      if (field == value) return
      field = value
      styleDirty = true
    }

  override var textColor: String = ""
    set(value) {
      if (field == value) return
      field = value
      styleDirty = true
    }

  override var mutedColor: String = ""
    set(value) {
      if (field == value) return
      field = value
      styleDirty = true
    }

  override var appearance: String = "light"
    set(value) {
      if (field == value) return
      field = value
      styleDirty = true
    }

  private var labelsDirty = false
  private var selectionDirty = false
  private var styleDirty = true
  private var onSelectionChange: Callback<(index: Double) -> Unit>? = null

  init {
    nativeState.bind(this)
    container.onIndexSelected = { index ->
      val rounded = index.toDouble()
      if (selectedIndex != rounded) {
        selectedIndex = rounded
        updateSegmentLabels()
        onSelectionChange?.callAndForget(rounded)
      }
    }
  }

  override fun setOnSelectionChange(listener: Callback<(index: Double) -> Unit>?) {
    onSelectionChange = listener
  }

  override fun afterUpdate() {
    nativeState.afterUpdate()
    if (labelsDirty) {
      labelsDirty = false
      selectionDirty = false
      styleDirty = false
      rebuildSegments()
      return
    }
    if (styleDirty || selectionDirty) {
      val animateSelection = selectionDirty && !styleDirty && container.isLaidOut
      styleDirty = false
      selectionDirty = false
      applyThemeAndSelection(animateSelection)
    }
  }

  private fun dp(value: Float): Int =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, container.resources.displayMetrics)
      .roundToInt()

  private fun parseColor(value: String, fallback: Int): Int {
    if (value.isBlank()) return fallback
    return parseCssColor(value) ?: fallback
  }

  private fun rebuildSegments() {
    container.removeAllViews()
    val horizontalPadding = dp(if (apportionsSegmentWidthsByContent) 10f else 6f)
    for (label in labels) {
      val item = TextView(container.context).apply {
        text = label
        gravity = Gravity.CENTER
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        setPadding(horizontalPadding, 0, horizontalPadding, 0)
        includeFontPadding = false
      }
      val params = LinearLayout.LayoutParams(
        if (apportionsSegmentWidthsByContent) ViewGroup.LayoutParams.WRAP_CONTENT else 0,
        ViewGroup.LayoutParams.MATCH_PARENT,
        1f,
      )
      container.addView(item, params)
    }
    applyThemeAndSelection(animate = false)
  }

  private fun applyThemeAndSelection(animate: Boolean) {
    val dark = appearance == "dark"
    val track = parseColor(
      trackColor,
      if (dark) 0x3D767680 else 0x1F767680,
    )
    val selectedBg = parseColor(
      selectedColor,
      if (dark) 0xFF3A3A3C.toInt() else Color.WHITE,
    )
    val selectedFg = parseColor(textColor, if (dark) Color.WHITE else 0xFF1C1C1E.toInt())
    val normalFg = parseColor(
      mutedColor,
      if (dark) 0xB8FFFFFF.toInt() else 0x99000000.toInt(),
    )
    container.applyPalette(dark = dark, track = track, thumb = selectedBg, selectedFg = selectedFg, normalFg = normalFg)
    container.setSelectedIndex(selectedIndex.roundToInt(), animate = animate)
    updateSegmentLabels()
  }

  private fun updateSegmentLabels() {
    val active = selectedIndex.roundToInt()
    val sizeSp = if (fontSize > 0) fontSize.toFloat() else 14f
    for (i in 0 until container.childCount) {
      val child = container.getChildAt(i) as? TextView ?: continue
      val isSelected = i == active
      child.setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
      child.setTextColor(if (isSelected) container.selectedFg else container.normalFg)
      child.typeface = if (isSelected) {
        Typeface.create("sans-serif-medium", Typeface.BOLD)
      } else {
        Typeface.create("sans-serif", Typeface.NORMAL)
      }
    }
  }

  private class AppleSegmentedLayout : LinearLayout(AndroidHost.context) {
    private val density = resources.displayMetrics.density
    private val insetPx = (2.5f * density).roundToInt()
    private val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val thumbPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val shadowPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val rimPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeWidth = 0.75f * density
    }
    private val dividerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      strokeWidth = maxOf(1f, 0.75f * density)
    }
    private val trackRect = RectF()
    private val thumbRect = RectF()
    private val shadowRect = RectF()

    var onIndexSelected: ((Int) -> Unit)? = null
    var selectedFg: Int = Color.BLACK
      private set
    var normalFg: Int = Color.GRAY
      private set

    private var darkMode = false
    private var trackColor = 0x1F767680
    private var thumbColor = Color.WHITE
    private var activeIndex = -1
    private var thumbLeft = Float.NaN
    private var thumbRight = Float.NaN
    private var targetLeft = Float.NaN
    private var targetRight = Float.NaN
    private var pressScale = 0f
    private var slideAnim: ValueAnimator? = null
    private var pressAnim: ValueAnimator? = null
    private var tracking = false

    init {
      orientation = HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setWillNotDraw(false)
      setPadding(insetPx, insetPx, insetPx, insetPx)
    }

    fun applyPalette(dark: Boolean, track: Int, thumb: Int, selectedFg: Int, normalFg: Int) {
      darkMode = dark
      trackColor = track
      thumbColor = thumb
      this.selectedFg = selectedFg
      this.normalFg = normalFg
      invalidate()
    }

    fun setSelectedIndex(index: Int, animate: Boolean) {
      activeIndex = index
      if (!isLaidOut || index !in 0 until childCount) {
        snapThumb()
        return
      }
      val child = getChildAt(index)
      val nextL = child.left.toFloat()
      val nextR = child.right.toFloat()
      if (!animate || thumbLeft.isNaN()) {
        slideAnim?.cancel()
        thumbLeft = nextL
        thumbRight = nextR
        targetLeft = nextL
        targetRight = nextR
        invalidate()
      } else {
        animateThumbTo(nextL, nextR)
      }
    }

    private fun snapThumb() {
      slideAnim?.cancel()
      if (activeIndex in 0 until childCount) {
        val child = getChildAt(activeIndex)
        thumbLeft = child.left.toFloat()
        thumbRight = child.right.toFloat()
        targetLeft = thumbLeft
        targetRight = thumbRight
      } else {
        thumbLeft = Float.NaN
        thumbRight = Float.NaN
      }
      invalidate()
    }

    private fun animateThumbTo(nextL: Float, nextR: Float) {
      if (targetLeft == nextL && targetRight == nextR && slideAnim?.isRunning == true) return
      val startL = if (thumbLeft.isNaN()) nextL else thumbLeft
      val startR = if (thumbRight.isNaN()) nextR else thumbRight
      targetLeft = nextL
      targetRight = nextR
      slideAnim?.cancel()
      slideAnim = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = 250L
        interpolator = APPLE_SPRING_EASE
        addUpdateListener { anim ->
          val t = anim.animatedValue as Float
          thumbLeft = startL + (nextL - startL) * t
          thumbRight = startR + (nextR - startR) * t
          invalidate()
        }
        start()
      }
    }

    private fun animatePress(to: Float) {
      pressAnim?.cancel()
      pressAnim = ValueAnimator.ofFloat(pressScale, to).apply {
        duration = if (to > pressScale) 110L else 180L
        interpolator = APPLE_SPRING_EASE
        addUpdateListener {
          pressScale = it.animatedValue as Float
          invalidate()
        }
        start()
      }
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
      super.onLayout(changed, l, t, r, b)
      if (slideAnim?.isRunning != true) snapThumb()
    }

    override fun onDraw(canvas: Canvas) {
      val w = width.toFloat()
      val h = height.toFloat()
      if (w <= 0f || h <= 0f) return

      val trackRadius = h / 2f
      trackRect.set(0f, 0f, w, h)
      trackPaint.color = trackColor
      canvas.drawRoundRect(trackRect, trackRadius, trackRadius, trackPaint)

      // Subtle vertical hairlines between unselected adjacent segments (fading near the thumb).
      if (childCount > 2) {
        val divTop = h * 0.27f
        val divBot = h * 0.73f
        val baseDividerAlpha = if (darkMode) 0x2E else 0x1E
        for (i in 1 until childCount) {
          val x = getChildAt(i).left.toFloat()
          val nearThumb = !thumbLeft.isNaN() && x >= thumbLeft - 4f * density && x <= thumbRight + 4f * density
          if (nearThumb) continue
          dividerPaint.color = if (darkMode) {
            Color.argb(baseDividerAlpha, 0xFF, 0xFF, 0xFF)
          } else {
            Color.argb(baseDividerAlpha, 0x00, 0x00, 0x00)
          }
          canvas.drawLine(x, divTop, x, divBot, dividerPaint)
        }
      }

      if (!thumbLeft.isNaN() && !thumbRight.isNaN() && thumbRight > thumbLeft) {
        val baseTop = insetPx.toFloat()
        val baseBot = h - insetPx.toFloat()
        val lift = pressScale * 1.1f * density
        val l = (thumbLeft - lift).coerceAtLeast(insetPx.toFloat() * 0.5f)
        val r = (thumbRight + lift).coerceAtMost(w - insetPx.toFloat() * 0.5f)
        val t = (baseTop - lift * 0.5f).coerceAtLeast(1f)
        val b = (baseBot + lift * 0.5f).coerceAtMost(h - 1f)
        val thumbRadius = (b - t) / 2f

        if (!darkMode) {
          shadowRect.set(l, t + 1f * density, r, b + 1.5f * density)
          shadowPaint.color = 0x1A000000
          canvas.drawRoundRect(shadowRect, thumbRadius, thumbRadius, shadowPaint)
        }

        thumbRect.set(l, t, r, b)
        thumbPaint.color = thumbColor
        canvas.drawRoundRect(thumbRect, thumbRadius, thumbRadius, thumbPaint)

        // Subtle iOS 26 specular glass rim on the active segment lens.
        rimPaint.shader = LinearGradient(
          0f, t, 0f, b,
          if (darkMode) 0x38FFFFFF else 0xCCFFFFFF.toInt(),
          if (darkMode) 0x08FFFFFF else 0x12000000,
          Shader.TileMode.CLAMP,
        )
        canvas.drawRoundRect(thumbRect, thumbRadius, thumbRadius, rimPaint)
        rimPaint.shader = null
      }
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
      if (childCount == 0) return false
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          tracking = true
          animatePress(1f)
          parent?.requestDisallowInterceptTouchEvent(true)
          selectAt(event.x)
          return true
        }
        MotionEvent.ACTION_MOVE -> {
          if (!tracking) return false
          selectAt(event.x)
          return true
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
          parent?.requestDisallowInterceptTouchEvent(false)
          tracking = false
          animatePress(0f)
          if (event.actionMasked == MotionEvent.ACTION_UP) {
            selectAt(event.x)
            performClick()
          }
          return true
        }
      }
      return super.onTouchEvent(event)
    }

    override fun performClick(): Boolean = super.performClick()

    private fun selectAt(x: Float) {
      val clamped = x.coerceIn(paddingLeft.toFloat(), (width - paddingRight).toFloat())
      for (i in 0 until childCount) {
        val child = getChildAt(i)
        if (clamped >= child.left && clamped <= child.right) {
          if (i != activeIndex) {
            activeIndex = i
            performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
            animateThumbTo(child.left.toFloat(), child.right.toFloat())
            onIndexSelected?.invoke(i)
          }
          break
        }
      }
    }

    override fun onDetachedFromWindow() {
      slideAnim?.cancel()
      pressAnim?.cancel()
      super.onDetachedFromWindow()
    }

    companion object {
      private val APPLE_SPRING_EASE = PathInterpolator(0.28f, 0.86f, 0.24f, 1f)
    }
  }

  companion object : HybridSegmentedControlViewSpec.Companion {
    override fun constructor(): HybridSegmentedControlView {
      val view = AppleSegmentedLayout()
      return HybridSegmentedControlView(ViewState(view), view)
    }
  }
}
