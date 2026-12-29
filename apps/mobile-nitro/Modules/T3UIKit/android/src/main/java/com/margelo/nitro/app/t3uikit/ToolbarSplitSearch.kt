package com.margelo.nitro.app.t3uikit

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Rect
import android.graphics.Typeface
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.text.Editable
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.animation.PathInterpolator
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toolbar
import com.margelo.nitro.navigation.AndroidNavigationChrome
import com.margelo.nitro.navigation.LiquidGlassSurface
import kotlin.math.roundToInt

private fun Context.dp(value: Float): Int = (value * resources.displayMetrics.density).roundToInt()

private val appleSpringEase = PathInterpolator(0.32f, 0.72f, 0f, 1f)

internal fun splitSegmentColor(palette: AndroidNavigationChrome.Palette): Int =
  if (palette.dark) liftColor(palette.screenBg, palette.headerFg, 0.12f) else palette.subtleBg

internal fun liftColor(base: Int, toward: Int, amount: Float): Int {
  fun channel(shift: Int) =
    (((base shr shift) and 0xFF) * (1f - amount) + ((toward shr shift) and 0xFF) * amount).roundToInt()
  return (0xFF shl 24) or (channel(16) shl 16) or (channel(8) shl 8) or channel(0)
}

/**
 * Apple iOS 26 unified Liquid Glass header action capsule:
 * adjoining bar buttons sit inside one continuous frosted glass pill with specular rim highlight
 * and subtle spring press response (no Material split-button rectangles or ink ripples).
 */
internal class SplitButtonGroup(context: Context, private val palette: AndroidNavigationChrome.Palette) :
  LinearLayout(context) {
  private val density = context.resources.displayMetrics.density
  private val pill = LinearLayout(context).apply {
    orientation = HORIZONTAL
    gravity = Gravity.CENTER_VERTICAL
    clipChildren = false
    clipToPadding = false
  }
  private val glassDrawable = LiquidGlassSurface.GlassDrawable(
    dark = palette.dark,
    density = density,
    cornerRadiusPx = context.dp(19f).toFloat(),
  )

  init {
    orientation = HORIZONTAL
    gravity = Gravity.CENTER_VERTICAL
    clipChildren = false
    clipToPadding = false
    setPadding(0, 0, context.dp(12f), 0)
    pill.background = glassDrawable
    pill.elevation = 4f * density
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      val shadowColor = if (palette.dark) 0x66000000 else 0x22000000
      pill.outlineAmbientShadowColor = shadowColor
      pill.outlineSpotShadowColor = shadowColor
    }
    addView(pill, LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, context.dp(38f)))
  }

  val actionCount: Int
    get() = pill.childCount

  fun addIcon(icon: Drawable, label: String, onClick: (View) -> Unit): View {
    val image = ImageView(context).apply {
      setImageDrawable(icon)
      scaleType = ImageView.ScaleType.FIT_CENTER
    }
    val size = context.dp(19f)
    return addSegment(label, onClick, image) {
      it.addView(image, FrameLayout.LayoutParams(size, size, Gravity.CENTER))
    }
  }

  fun addText(text: String, onClick: (View) -> Unit): View {
    val label = TextView(context).apply {
      this.text = text
      setTextColor(palette.headerFg)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
      typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
      setPadding(context.dp(13f), 0, context.dp(13f), 0)
      gravity = Gravity.CENTER
    }
    return addSegment(text, onClick, label) {
      it.addView(label, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }
  }

  private fun addSegment(
    label: String,
    onClick: (View) -> Unit,
    target: View,
    content: (FrameLayout) -> Unit,
  ): View {
    val highlight = GradientDrawable().apply {
      cornerRadius = context.dp(16f).toFloat()
      setColor(Color.TRANSPARENT)
    }
    val pressedTint = if (palette.dark) 0x22FFFFFF else 0x12000000
    val segment = FrameLayout(context).apply {
      contentDescription = label
      isClickable = true
      isFocusable = true
      minimumWidth = context.dp(38f)
      background = highlight
      setOnClickListener { onClick(it) }
      setOnTouchListener { _, event ->
        when (event.actionMasked) {
          MotionEvent.ACTION_DOWN -> {
            highlight.setColor(pressedTint)
            target.animate().scaleX(0.86f).scaleY(0.86f).alpha(0.65f).setDuration(90L).start()
          }
          MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
            highlight.setColor(Color.TRANSPARENT)
            target.animate().scaleX(1f).scaleY(1f).alpha(1f).setDuration(180L).start()
          }
        }
        false
      }
    }
    content(segment)
    val params = LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.MATCH_PARENT).apply {
      val inset = context.dp(2f)
      setMargins(inset, inset, inset, inset)
    }
    pill.addView(segment, params)
    return segment
  }
}

/** The toolbar's navigation button, when it shows an icon. */
internal fun navigationButton(toolbar: Toolbar): View? {
  val icon = toolbar.navigationIcon ?: return null
  for (index in 0 until toolbar.childCount) {
    val child = toolbar.getChildAt(index)
    if (child is ImageView && child.drawable === icon) return child
  }
  return null
}

/** Draws its Liquid Glass pill between [setSpan]'s edges and clips its children to it. */
internal class PillLayout(context: Context) : FrameLayout(context) {
  var shape: Drawable? = null
  private var spanLeft = -1
  private var spanRight = -1

  fun setSpan(left: Int, right: Int) {
    spanLeft = left
    spanRight = right
    invalidate()
  }

  override fun dispatchDraw(canvas: Canvas) {
    val left = if (spanLeft < 0) 0 else spanLeft
    val right = if (spanRight < 0) width else spanRight
    shape?.setBounds(left, 0, right, height)
    shape?.draw(canvas)
    val save = canvas.save()
    canvas.clipRect(left, 0, right, height)
    super.dispatchDraw(canvas)
    canvas.restoreToCount(save)
  }
}

/**
 * Apple iOS 26 Liquid Glass toolbar search:
 * expands cleanly out of the header's search button into a frosted specular capsule with an iOS
 * chevron dismiss circle and circular tinted clear glyph.
 */
internal class ToolbarSearch(
  private val toolbar: Toolbar,
  private val palette: AndroidNavigationChrome.Palette,
  private val hint: String,
  private val onText: (String) -> Unit,
  private val onSubmit: (String) -> Unit,
  private val onClosed: () -> Unit,
) {
  private val context = toolbar.context
  private val density = context.resources.displayMetrics.density
  private val container = FrameLayout(context)
  private val back = ImageView(context)
  private val pill = PillLayout(context)
  private val glyph = ImageView(context)
  private val field = EditText(context)
  private val clearWrap = FrameLayout(context)
  private val clearBadge = ImageView(context)
  private val pillGlass = LiquidGlassSurface.GlassDrawable(
    dark = palette.dark,
    density = density,
    cornerRadiusPx = context.dp(19f).toFloat(),
  )
  private var hidden: List<Pair<View, Int>> = emptyList()
  private var toolbarClippedChildren = true
  private var segmentBounds = Rect()
  private var header: BitmapDrawable? = null
  private var leadingCenter: Float? = null
  private var animator: ValueAnimator? = null
  var isOpen = false
    private set

  init {
    val muted = palette.headerMuted
    val backGlass = LiquidGlassSurface.GlassDrawable(
      dark = palette.dark,
      density = density,
      cornerRadiusPx = context.dp(19f).toFloat(),
    )
    back.apply {
      setImageDrawable(icon("ic_t3_chevron_left", palette.headerFg) ?: icon("ic_t3_arrow_back", palette.headerFg))
      scaleType = ImageView.ScaleType.CENTER
      contentDescription = "Close search"
      background = backGlass
      elevation = 4f * density
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        val shadow = if (palette.dark) 0x66000000 else 0x22000000
        outlineAmbientShadowColor = shadow
        outlineSpotShadowColor = shadow
      }
      setOnTouchListener { v, event ->
        when (event.actionMasked) {
          MotionEvent.ACTION_DOWN -> {
            backGlass.pressedFraction = 1f
            v.animate().scaleX(0.91f).scaleY(0.91f).setDuration(90L).start()
          }
          MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
            backGlass.pressedFraction = 0f
            v.animate().scaleX(1f).scaleY(1f).setDuration(180L).start()
          }
        }
        false
      }
      setOnClickListener { close() }
    }
    pill.shape = pillGlass
    pill.elevation = 4f * density
    glyph.setImageDrawable(icon("ic_t3_search", muted))
    field.apply {
      background = null
      setPadding(0, 0, 0, 0)
      this.hint = this@ToolbarSearch.hint
      setTextColor(palette.headerFg)
      setHintTextColor(muted)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
      isSingleLine = true
      imeOptions = EditorInfo.IME_ACTION_SEARCH or EditorInfo.IME_FLAG_NO_FULLSCREEN
      addTextChangedListener(
        object : TextWatcher {
          override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
          override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
          override fun afterTextChanged(s: Editable?) {
            val text = s?.toString() ?: ""
            fadeClear(text.isNotEmpty())
            onText(text)
          }
        },
      )
      setOnEditorActionListener { _, _, _ ->
        hideKeyboard()
        onSubmit(text?.toString() ?: "")
        true
      }
    }
    // iOS UISearchBar circular tinted clear button.
    clearBadge.apply {
      setImageDrawable(icon("ic_t3_close", if (palette.dark) 0xFF1C1C1E.toInt() else 0xFFFFFFFF.toInt()))
      scaleType = ImageView.ScaleType.FIT_CENTER
      val p = context.dp(3.5f)
      setPadding(p, p, p, p)
      background = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(if (palette.dark) 0xFF8E8E93.toInt() else 0xFFAEAEB2.toInt())
      }
    }
    clearWrap.apply {
      contentDescription = "Clear search"
      alpha = 0f
      visibility = View.INVISIBLE
      addView(
        clearBadge,
        FrameLayout.LayoutParams(context.dp(18f), context.dp(18f), Gravity.CENTER),
      )
      setOnClickListener { field.setText("") }
    }
    val glyphSize = context.dp(18f)
    pill.addView(glyph, FrameLayout.LayoutParams(glyphSize, glyphSize, Gravity.CENTER_VERTICAL or Gravity.START).apply {
      marginStart = context.dp(13f)
    })
    pill.addView(field, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT).apply {
      marginStart = context.dp(40f)
      marginEnd = context.dp(38f)
    })
    pill.addView(clearWrap, FrameLayout.LayoutParams(context.dp(38f), context.dp(38f), Gravity.CENTER_VERTICAL or Gravity.END))
    container.addView(back, FrameLayout.LayoutParams(context.dp(38f), context.dp(38f), Gravity.CENTER_VERTICAL or Gravity.START))
    container.addView(pill, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, context.dp(38f), Gravity.CENTER_VERTICAL).apply {
      marginStart = context.dp(46f)
      marginEnd = context.dp(12f)
    })
  }

  private fun icon(name: String, tint: Int): Drawable? {
    val id = context.resources.getIdentifier(name, "drawable", context.packageName)
    if (id == 0) return null
    return context.getDrawable(id)?.mutate()?.apply { setTint(tint) }
  }

  private fun fadeClear(show: Boolean) {
    val shown = clearWrap.visibility == View.VISIBLE && clearWrap.alpha > 0f
    if (show == shown) return
    clearWrap.animate().cancel()
    if (show) {
      clearWrap.visibility = View.VISIBLE
      clearWrap.scaleX = 0.6f
      clearWrap.scaleY = 0.6f
      clearWrap.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(150L).setInterpolator(appleSpringEase).start()
    } else {
      clearWrap.animate().alpha(0f).setDuration(100L).withEndAction { clearWrap.visibility = View.INVISIBLE }.start()
    }
  }

  private fun boundsIn(view: View, ancestor: View): Rect {
    val a = IntArray(2)
    val b = IntArray(2)
    view.getLocationInWindow(a)
    ancestor.getLocationInWindow(b)
    return Rect(a[0] - b[0], a[1] - b[1], a[0] - b[0] + view.width, a[1] - b[1] + view.height)
  }

  private fun snapshot(): BitmapDrawable? {
    if (toolbar.width <= 0 || toolbar.height <= 0) return null
    val bitmap = Bitmap.createBitmap(toolbar.width, toolbar.height, Bitmap.Config.ARGB_8888)
    toolbar.draw(Canvas(bitmap))
    return BitmapDrawable(context.resources, bitmap).apply { setBounds(0, 0, toolbar.width, toolbar.height) }
  }

  /** Opens from [segment], the search button the field grows out of. */
  fun open(segment: View, initialText: String) {
    if (isOpen) return
    isOpen = true
    animator?.cancel()
    segmentBounds = boundsIn(segment, toolbar)
    leadingCenter = navigationButton(toolbar)?.takeIf { it.visibility == View.VISIBLE }?.let {
      boundsIn(it, toolbar).exactCenterX()
    }
    header?.bitmap?.recycle()
    header = snapshot()
    hidden = (0 until toolbar.childCount).map { toolbar.getChildAt(it) }.filter { it !== container }.map { it to it.visibility }
    for ((view, _) in hidden) view.visibility = View.GONE
    if (container.parent == null) {
      toolbar.addView(container, Toolbar.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }
    container.clipChildren = false
    toolbarClippedChildren = toolbar.clipChildren
    toolbar.clipChildren = false
    container.visibility = View.VISIBLE
    header?.let {
      it.alpha = 255
      toolbar.overlay.add(it)
    }
    clearWrap.visibility = View.INVISIBLE
    clearWrap.alpha = 0f
    setText(initialText)
    setProgress(0f)
    container.post {
      animate(0f, 1f, 280L) { done -> if (done) header?.let { toolbar.overlay.remove(it) } }
      field.requestFocus()
      (context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager).showSoftInput(field, 0)
    }
  }

  fun close() {
    if (!isOpen) return
    isOpen = false
    hideKeyboard()
    if (field.text.isNotEmpty()) field.setText("")
    header?.let {
      toolbar.overlay.remove(it)
      toolbar.overlay.add(it)
    }
    animate(1f, 0f, 240L) { done ->
      if (done) restore()
      onClosed()
    }
  }

  fun setText(text: String) {
    if (!isOpen) return
    field.setText(text)
    field.setSelection(field.text.length)
  }

  fun dismissNow() {
    if (!isOpen) return
    isOpen = false
    animator?.cancel()
    hideKeyboard()
    if (field.text.isNotEmpty()) field.setText("")
    restore()
  }

  private fun restore() {
    toolbar.clipChildren = toolbarClippedChildren
    for ((view, visibility) in hidden) view.visibility = visibility
    hidden = emptyList()
    (container.parent as? ViewGroup)?.removeView(container)
    header?.let {
      toolbar.overlay.remove(it)
      it.bitmap.recycle()
    }
    header = null
  }

  private fun hideKeyboard() {
    field.clearFocus()
    (context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager)
      .hideSoftInputFromWindow(field.windowToken, 0)
  }

  private fun animate(from: Float, to: Float, duration: Long, end: (Boolean) -> Unit): ValueAnimator {
    animator?.cancel()
    var cancelled = false
    return ValueAnimator.ofFloat(from, to).apply {
      this.duration = duration
      interpolator = appleSpringEase
      addUpdateListener { setProgress(it.animatedValue as Float) }
      addListener(
        object : AnimatorListenerAdapter() {
          override fun onAnimationCancel(animation: Animator) {
            cancelled = true
          }

          override fun onAnimationEnd(animation: Animator) {
            if (animator === animation) animator = null
            end(!cancelled)
          }
        },
      )
      animator = this
      start()
    }
  }

  private fun setProgress(t: Float) {
    if (pill.width <= 0) return
    val pillInToolbar = boundsIn(pill, toolbar)
    val startLeft = segmentBounds.left - pillInToolbar.left
    val startRight = segmentBounds.right - pillInToolbar.left
    val left = (startLeft * (1f - t)).roundToInt()
    val right = (startRight + (pill.width - startRight) * t).roundToInt()
    pill.setSpan(left, right)
    val glyphSize = context.dp(18f)
    val startInset = ((startRight - startLeft) - glyphSize) / 2f
    val inset = startInset + (context.dp(13f) - startInset) * t
    glyph.translationX = left + inset - context.dp(13f)
    field.translationX = glyph.translationX
    glyph.setColorFilter(blend(palette.headerFg, palette.headerMuted, t))
    field.alpha = ((t - 0.55f) / 0.45f).coerceIn(0f, 1f)
    val leading = leadingCenter
    if (leading != null) {
      back.translationX = 0f
      back.translationX = leading - boundsIn(back, toolbar).exactCenterX()
      back.alpha = ((t - 0.15f) / 0.6f).coerceIn(0f, 1f)
      back.scaleX = 1f
      back.scaleY = 1f
    } else {
      back.translationX = 0f
      back.alpha = ((t - 0.2f) / 0.8f).coerceIn(0f, 1f)
      val scale = 0.65f + 0.35f * t
      back.scaleX = scale
      back.scaleY = scale
    }
    header?.alpha = ((1f - t / 0.45f).coerceIn(0f, 1f) * 255).toInt()
  }

  private fun blend(from: Int, to: Int, t: Float): Int {
    fun channel(shift: Int) = (((from shr shift) and 0xFF) * (1f - t) + ((to shr shift) and 0xFF) * t).roundToInt()
    return (channel(24) shl 24) or (channel(16) shl 16) or (channel(8) shl 8) or channel(0)
  }
}
