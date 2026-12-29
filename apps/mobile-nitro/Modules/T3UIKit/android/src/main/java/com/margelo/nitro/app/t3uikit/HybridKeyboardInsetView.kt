package com.margelo.nitro.app.t3uikit

import android.content.Context
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RenderEffect
import android.graphics.RenderNode
import android.graphics.Shader
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.view.Gravity
import android.view.MotionEvent
import android.view.SurfaceView
import android.view.TextureView
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.view.inputmethod.InputMethodManager
import android.webkit.WebView
import android.widget.EditText
import android.widget.ImageButton
import android.widget.ImageView
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import com.margelo.nitro.navigation.AndroidNavigationChrome
import com.margelo.nitro.navigation.LiquidGlassSurface
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.EndAnchoredList
import com.margelo.nitro.renderer.HybridListView
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.NitroViewGroup
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.roundToInt

class HybridKeyboardInsetView
private constructor(
  private val host: KeyboardInsetHostView,
  override val nativeState: ViewState,
) : HybridKeyboardInsetViewSpec(), NativeView, ViewOperations by nativeState {
  override var anchorsToEnd: Boolean
    get() = host.anchorsToEnd
    set(value) {
      host.anchorsToEnd = value
    }

  override var contentRise: Double
    get() = host.contentRise.toDouble()
    set(value) {
      host.contentRise = value.toFloat()
    }

  override var topEdgeFadeHeight: Double
    get() = host.topEdgeFadeHeight.toDouble()
    set(value) {
      host.topEdgeFadeHeight = value.toFloat()
    }

  init {
    nativeState.bind(this)
  }

  companion object : HybridKeyboardInsetViewSpec.Companion {
    override fun constructor(): HybridKeyboardInsetView {
      val host = KeyboardInsetHostView(AndroidHost.context)
      return HybridKeyboardInsetView(host, ViewState(host))
    }
  }
}

internal class KeyboardInsetHostView(context: Context) : NitroViewGroup(context) {
  private val density = context.resources.displayMetrics.density
  private val scrollToEndSizePx = (40 * density).roundToInt()
  private val scrollToEndThresholdPx = (320 * density).roundToInt()
  private val scrollToEndMarginPx = (16 * density).roundToInt()
  private val releaseDragPx = 16 * density
  private val scrollToEndButton = makeScrollToEndButton(context)
  private val topEdgeBlurView = TopEdgeBlurView(context)
  private var scrollToEndShown = false

  private var imeWindowPx = 0
  private var navWindowPx = 0
  private var statusBarTopPx = 0
  // How far the riding children currently lift for the keyboard.
  private var imeBottomPx = 0
  private var boundList: EndAnchoredList? = null
  private var boundListView: View? = null
  private var scrollListenerAttached = false
  private val scrollChangedListener = ViewTreeObserver.OnScrollChangedListener {
    if (topEdgeFadeHeight > 0f) topEdgeBlurView.onSourceInvalidated()
  }
  private val chromeListener: () -> Unit = {
    topEdgeBlurView.refreshTheme()
    styleScrollToEndButton()
  }
  private val childLayoutListener =
    View.OnLayoutChangeListener { _, _, top, _, bottom, _, oldTop, _, oldBottom ->
      if (top != oldTop || bottom != oldBottom) {
        post { applyInsetsToChildren() }
      }
    }

  var anchorsToEnd: Boolean = false
    set(value) {
      if (field == value) return
      field = value
      boundList?.anchorsToEnd = value
      if (!value) setScrollToEndVisible(false)
      applyInsetsToChildren()
    }

  var contentRise: Float = 0f
    set(value) {
      if (field == value) return
      field = value
      applyInsetsToChildren()
    }

  var topEdgeFadeHeight: Float = 0f
    set(value) {
      val clamped = value.coerceAtLeast(0f)
      if (field == clamped) return
      field = clamped
      syncScrollListener()
      positionTopEdgeBlurView()
      invalidate()
    }

  init {
    isChildrenDrawingOrderEnabled = true
    addView(topEdgeBlurView)
    addView(scrollToEndButton)
    scrollToEndButton.setOnClickListener {
      boundList?.scrollToEnd(animated = true)
    }

    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      updateIme(insets)
      insets
    }

    ViewCompat.setWindowInsetsAnimationCallback(
      this,
      object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
        override fun onProgress(
          insets: WindowInsetsCompat,
          runningAnimations: MutableList<WindowInsetsAnimationCompat>,
        ): WindowInsetsCompat {
          updateIme(insets)
          return insets
        }
      },
    )
  }

  private fun styleScrollToEndButton() {
    val palette = AndroidNavigationChrome.paletteFor(context)
    val glass = LiquidGlassSurface.GlassDrawable(
      dark = palette.dark,
      density = density,
      cornerRadiusPx = scrollToEndSizePx / 2f,
    )
    scrollToEndButton.background = glass
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      val shadowColor = if (palette.dark) 0x77000000 else 0x29000000
      scrollToEndButton.outlineAmbientShadowColor = shadowColor
      scrollToEndButton.outlineSpotShadowColor = shadowColor
    }
    val iconRes = context.resources.getIdentifier("ic_t3_chevron_down", "drawable", context.packageName)
      .takeIf { it != 0 }
      ?: context.resources.getIdentifier("ic_t3_arrow_down", "drawable", context.packageName)
    if (iconRes != 0) {
      val drawable = context.resources.getDrawable(iconRes, context.theme)?.mutate()
      drawable?.setTint(palette.headerFg)
      scrollToEndButton.setImageDrawable(drawable)
    }
    scrollToEndButton.setOnTouchListener { v, event ->
      when (event.actionMasked) {
        android.view.MotionEvent.ACTION_DOWN -> {
          glass.pressedFraction = 1f
          v.animate().scaleX(0.91f).scaleY(0.91f).setDuration(90L).start()
        }
        android.view.MotionEvent.ACTION_UP, android.view.MotionEvent.ACTION_CANCEL -> {
          glass.pressedFraction = 0f
          v.animate().scaleX(1f).scaleY(1f).setDuration(180L).start()
        }
      }
      false
    }
  }

  private fun makeScrollToEndButton(context: Context): ImageButton {
    return ImageButton(context).apply {
      scaleType = ImageView.ScaleType.CENTER_INSIDE
      elevation = 6f * density
      alpha = 0f
      visibility = View.GONE
      contentDescription = "Scroll to bottom"
    }
  }

  private fun setScrollToEndVisible(show: Boolean) {
    if (scrollToEndShown == show) return
    scrollToEndShown = show
    scrollToEndButton.animate().cancel()
    if (show) {
      scrollToEndButton.visibility = View.VISIBLE
      scrollToEndButton.animate().alpha(1f).setDuration(150).start()
    } else {
      scrollToEndButton.animate().alpha(0f).setDuration(120).withEndAction {
        if (!scrollToEndShown) scrollToEndButton.visibility = View.GONE
      }.start()
    }
  }

  private fun isNativeOverlay(child: View): Boolean =
    child === scrollToEndButton || child === topEdgeBlurView

  private fun detachScrollListener() {
    if (!scrollListenerAttached) return
    val vto = viewTreeObserver
    if (vto.isAlive) {
      vto.removeOnScrollChangedListener(scrollChangedListener)
    }
    scrollListenerAttached = false
  }

  private fun syncScrollListener() {
    val shouldAttach = isAttachedToWindow && topEdgeFadeHeight > 0f
    if (shouldAttach == scrollListenerAttached) return
    if (shouldAttach) {
      val vto = viewTreeObserver
      if (vto.isAlive) {
        vto.addOnScrollChangedListener(scrollChangedListener)
        scrollListenerAttached = true
      }
    } else {
      detachScrollListener()
    }
  }

  private fun updateIme(insets: WindowInsetsCompat) {
    val ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
    val nav = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom
    val statusTop = insets.getInsets(WindowInsetsCompat.Type.statusBars()).top
    if (imeWindowPx == ime && navWindowPx == nav && statusBarTopPx == statusTop) return
    imeWindowPx = ime
    navWindowPx = nav
    statusBarTopPx = statusTop
    applyInsetsToChildren()
  }

  private fun isRiding(child: View): Boolean {
    if (isNativeOverlay(child) || child is HybridListView.ListViewShell) return false
    val childHeight = child.height.takeIf { it > 0 } ?: child.measuredHeight
    return height > 0 && childHeight > 0 && childHeight < height - (48 * density).roundToInt()
  }

  // The riding children lift together just far enough to keep the lowest 8 dp above the keyboard.
  // Resting at the navigation inset plus 8 dp that is the keyboard's overlap past the navigation
  // bar; a composer resting lower, beside an expanded split's sidebar tab bar, travels further.
  private fun keyboardLiftPx(): Int {
    if (imeWindowPx <= navWindowPx) return 0
    var lowestGap = -1
    for (i in 0 until childCount) {
      val child = getChildAt(i)
      if (!isRiding(child)) continue
      val gap = height - child.bottom
      if (lowestGap < 0 || gap < lowestGap) lowestGap = gap
    }
    if (lowestGap < 0) return imeWindowPx - navWindowPx
    val location = IntArray(2)
    getLocationInWindow(location)
    val belowView = (rootView.height - location[1] - height).coerceAtLeast(0)
    return (imeWindowPx - belowView - lowestGap + (8 * density).roundToInt()).coerceAtLeast(0)
  }

  private fun findEndAnchoredList(root: ViewGroup): EndAnchoredList? {
    for (i in 0 until root.childCount) {
      val child = root.getChildAt(i)
      if (isNativeOverlay(child)) continue
      if (child is HybridListView.ListViewShell) {
        return child.endAnchoredList
      }
      if (child is ViewGroup) {
        val found = findEndAnchoredList(child)
        if (found != null) return found
      }
    }
    return null
  }

  private fun findListRootChild(): View? {
    for (i in 0 until childCount) {
      val child = getChildAt(i)
      if (isNativeOverlay(child)) continue
      if (child is HybridListView.ListViewShell) return child
      if (child is ViewGroup && findEndAnchoredList(child) != null) return child
    }
    return null
  }

  private fun syncBoundList() {
    val found = findEndAnchoredList(this)
    val listRoot = findListRootChild()
    if (listRoot !== boundListView) {
      boundListView = listRoot
      topEdgeBlurView.setSourceView(listRoot)
    }
    if (found !== boundList) {
      boundList?.setOnScrollDistanceFromEndChanged(null)
      boundList = found
      if (found != null) {
        found.anchorsToEnd = anchorsToEnd
        found.setOnScrollDistanceFromEndChanged { distPx ->
          setScrollToEndVisible(anchorsToEnd && distPx > scrollToEndThresholdPx)
        }
      }
    }
  }

  /** A page that only scrolls, unlike a chat or a screen whose composer rides on the keyboard. */
  private val isPage: Boolean
    get() = !anchorsToEnd && (0 until childCount).none { isRiding(getChildAt(it)) }

  fun releaseKeyboard() {
    val focus = rootView.findFocus()?.takeIf { it.onCheckIsTextEditor() } ?: return
    focus.clearFocus()
    ContextCompat.getSystemService(context, InputMethodManager::class.java)
      ?.hideSoftInputFromWindow(windowToken, 0)
  }

  private var touchX = 0f
  private var touchY = 0f
  private var mayRelease = false

  // Watched here rather than intercepted, so rows, the list and a sheet still get every touch.
  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        touchX = event.x
        touchY = event.y
        mayRelease = imeWindowPx > navWindowPx && isPage && !scrollsText(touchX, touchY)
      }
      MotionEvent.ACTION_MOVE -> {
        val dragged = abs(event.y - touchY)
        if (mayRelease && dragged > releaseDragPx && dragged > abs(event.x - touchX)) {
          mayRelease = false
          releaseKeyboard()
        }
      }
      MotionEvent.ACTION_UP -> {
        val slop = ViewConfiguration.get(context).scaledTouchSlop
        if (mayRelease && hypot(event.x - touchX, event.y - touchY) <= slop && isEmptyAt(touchX, touchY)) {
          releaseKeyboard()
        }
        mayRelease = false
      }
      MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_POINTER_DOWN -> mayRelease = false
    }
    return super.dispatchTouchEvent(event)
  }

  private fun scrollsText(x: Float, y: Float): Boolean =
    viewsAt(x, y).any { it is EditText && (it.canScrollVertically(1) || it.canScrollVertically(-1)) }

  private fun isEmptyAt(x: Float, y: Float): Boolean =
    viewsAt(x, y).none { it.isClickable || it is EditText }

  /** The views under a point, outermost first. */
  private fun viewsAt(x: Float, y: Float): List<View> {
    val found = ArrayList<View>()
    var group: ViewGroup? = this
    var localX = x
    var localY = y
    while (group != null) {
      val parent = group
      group = null
      for (index in parent.childCount - 1 downTo 0) {
        val child = parent.getChildAt(index)
        val childX = localX + parent.scrollX - child.x
        val childY = localY + parent.scrollY - child.y
        if (child.visibility != View.VISIBLE || childX < 0 || childY < 0 || childX >= child.width || childY >= child.height) {
          continue
        }
        found += child
        localX = childX
        localY = childY
        group = child as? ViewGroup
        break
      }
    }
    return found
  }

  private fun applyInsetsToChildren() {
    syncBoundList()
    imeBottomPx = keyboardLiftPx()
    val translation = -imeBottomPx.toFloat()

    var coveredPx = 0
    for (i in 0 until childCount) {
      val child = getChildAt(i)
      if (isRiding(child)) {
        child.translationY = translation
        // A child floating nearer the top rides the keyboard too, but covers none of the list's end.
        if (height - child.bottom < child.top) {
          coveredPx = max(coveredPx, height - child.top + imeBottomPx)
        }
      }
    }
    // Content placed part-way down keeps that place in the space the composer and keyboard leave.
    val rise = -coveredPx * contentRise
    for (i in 0 until childCount) {
      val child = getChildAt(i)
      if (isNativeOverlay(child) || child is HybridListView.ListViewShell) continue
      val childHeight = child.height.takeIf { it > 0 } ?: child.measuredHeight
      if (height > 0 && childHeight >= height - (48 * density).roundToInt()) {
        child.translationY = rise
      }
    }

    // The list runs under the composer to the bottom edge, so its padding starts at the composer's
    // top edge. The composer's height alone leaves out the navigation inset it rests above.
    val listBottom = max(coveredPx, imeBottomPx)
    boundList?.setExtraBottomPaddingPx(listBottom + (12 * density).roundToInt())

    positionTopEdgeBlurView()
    positionScrollToEndButton(listBottom)
  }

  private fun positionTopEdgeBlurView() {
    val fadeHeightPx = (topEdgeFadeHeight * density).roundToInt().coerceAtLeast(0)
    if (fadeHeightPx <= 0 || width <= 0 || height <= 0) {
      if (topEdgeBlurView.visibility != View.GONE) {
        topEdgeBlurView.visibility = View.GONE
      }
      topEdgeBlurView.releaseNodes()
      return
    }
    val clampedHeight = fadeHeightPx.coerceAtMost(height)
    if (topEdgeBlurView.visibility != View.VISIBLE) {
      topEdgeBlurView.visibility = View.VISIBLE
    }
    topEdgeBlurView.measure(
      MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY),
      MeasureSpec.makeMeasureSpec(clampedHeight, MeasureSpec.EXACTLY),
    )
    topEdgeBlurView.layout(0, 0, width, clampedHeight)
    topEdgeBlurView.setSourceView(boundListView)
    topEdgeBlurView.setStatusBarTopPx(statusBarTopPx)
    topEdgeBlurView.markDirty()
  }

  override fun getChildDrawingOrder(childCount: Int, drawingPosition: Int): Int {
    if (topEdgeFadeHeight <= 0f || topEdgeBlurView.visibility != View.VISIBLE) {
      return drawingPosition
    }
    val blurIndex = indexOfChild(topEdgeBlurView)
    val listIndex = boundListView?.let { indexOfChild(it) } ?: -1
    if (blurIndex < 0 || listIndex < 0 || blurIndex == listIndex) return drawingPosition
    // Draw the top progressive blur immediately after the scrolling list so floating overlays
    // (browser preview, composer command menu, header buttons) stay sharp above it.
    return if (blurIndex < listIndex) {
      when {
        drawingPosition < blurIndex -> drawingPosition
        drawingPosition < listIndex -> drawingPosition + 1
        drawingPosition == listIndex -> blurIndex
        else -> drawingPosition
      }
    } else {
      when {
        drawingPosition <= listIndex -> drawingPosition
        drawingPosition == listIndex + 1 -> blurIndex
        drawingPosition <= blurIndex -> drawingPosition - 1
        else -> drawingPosition
      }
    }
  }

  private fun overlapsTopBlurRegion(target: View): Boolean {
    val fadeHeightPx = topEdgeBlurView.height
    if (fadeHeightPx <= 0) return false
    if (!target.isLaidOut) return true
    val captureBottom = fadeHeightPx + topEdgeBlurView.capturePadPx
    var top = 0f
    var current: View? = target
    while (current != null && current !== this) {
      val parent = current.parent as? View ?: return true
      top += current.top + current.translationY - parent.scrollY
      current = parent
    }
    if (current !== this) return true
    return top < captureBottom && top + target.height > 0f
  }

  @Suppress("OVERRIDE_DEPRECATION")
  override fun onDescendantInvalidated(child: View, target: View) {
    super.onDescendantInvalidated(child, target)
    if (
      topEdgeFadeHeight > 0f &&
      !isNativeOverlay(child) &&
      (boundListView == null || child === boundListView) &&
      overlapsTopBlurRegion(target)
    ) {
      topEdgeBlurView.onSourceInvalidated()
    }
  }

  private fun positionScrollToEndButton(listBottom: Int) {
    if (width <= 0 || height <= 0) return
    val left = width - scrollToEndSizePx - scrollToEndMarginPx
    val bottomClearance = listBottom + (12 * density).roundToInt()
    val top = (height - bottomClearance - scrollToEndSizePx).coerceAtLeast(0)
    scrollToEndButton.measure(
      MeasureSpec.makeMeasureSpec(scrollToEndSizePx, MeasureSpec.EXACTLY),
      MeasureSpec.makeMeasureSpec(scrollToEndSizePx, MeasureSpec.EXACTLY),
    )
    scrollToEndButton.layout(left, top, left + scrollToEndSizePx, top + scrollToEndSizePx)
    if (indexOfChild(scrollToEndButton) != childCount - 1) {
      scrollToEndButton.bringToFront()
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    AndroidNavigationChrome.addListener(chromeListener)
    topEdgeBlurView.refreshTheme()
    styleScrollToEndButton()
    syncScrollListener()
    ViewCompat.requestApplyInsets(this)
    post { applyInsetsToChildren() }
  }

  override fun onDetachedFromWindow() {
    AndroidNavigationChrome.removeListener(chromeListener)
    detachScrollListener()
    topEdgeBlurView.releaseNodes()
    super.onDetachedFromWindow()
  }

  override fun onViewAdded(child: View?) {
    super.onViewAdded(child)
    if (child != null && !isNativeOverlay(child)) {
      child.addOnLayoutChangeListener(childLayoutListener)
      post { applyInsetsToChildren() }
    }
  }

  override fun onViewRemoved(child: View?) {
    super.onViewRemoved(child)
    child?.removeOnLayoutChangeListener(childLayoutListener)
    if (child != null && !isNativeOverlay(child)) {
      post { applyInsetsToChildren() }
    }
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    val state = tag as? ViewState
    val desiredWidth = state?.layoutFrame?.width ?: 0.0
    val desiredHeight = state?.layoutFrame?.height ?: 0.0
    val w =
      if (MeasureSpec.getMode(widthMeasureSpec) == MeasureSpec.UNSPECIFIED)
        (desiredWidth * density).roundToInt()
      else MeasureSpec.getSize(widthMeasureSpec)
    val h =
      if (MeasureSpec.getMode(heightMeasureSpec) == MeasureSpec.UNSPECIFIED)
        (desiredHeight * density).roundToInt()
      else MeasureSpec.getSize(heightMeasureSpec)
    setMeasuredDimension(w, h)
    for (index in 0 until childCount) {
      val child = getChildAt(index)
      if (child === scrollToEndButton) {
        child.measure(
          MeasureSpec.makeMeasureSpec(scrollToEndSizePx, MeasureSpec.EXACTLY),
          MeasureSpec.makeMeasureSpec(scrollToEndSizePx, MeasureSpec.EXACTLY),
        )
        continue
      }
      if (child === topEdgeBlurView) {
        val fadeH = (topEdgeFadeHeight * density).roundToInt().coerceIn(0, h)
        child.measure(
          MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY),
          MeasureSpec.makeMeasureSpec(fadeH, MeasureSpec.EXACTLY),
        )
        continue
      }
      val childState = child.tag as? ViewState ?: continue
      val pixelWidth = (childState.layoutFrame.width * childState.density).roundToInt().coerceAtLeast(0)
      val pixelHeight = (childState.layoutFrame.height * childState.density).roundToInt().coerceAtLeast(0)
      child.measure(
        MeasureSpec.makeMeasureSpec(pixelWidth, MeasureSpec.EXACTLY),
        MeasureSpec.makeMeasureSpec(pixelHeight, MeasureSpec.EXACTLY),
      )
    }
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    for (index in 0 until childCount) {
      val child = getChildAt(index)
      if (isNativeOverlay(child)) continue
      val childState = child.tag as? ViewState ?: continue
      val x = (childState.layoutFrame.x * childState.density).roundToInt()
      val y = (childState.layoutFrame.y * childState.density).roundToInt()
      child.layout(x, y, x + child.measuredWidth, y + child.measuredHeight)
    }
    applyInsetsToChildren()
  }

  companion object {
    /** The page a view is on, or null on a screen with a composer. */
    fun pageAround(view: View): KeyboardInsetHostView? =
      generateSequence(view.parent) { it.parent }
        .filterIsInstance<KeyboardInsetHostView>()
        .firstOrNull()
        ?.takeIf { it.isPage }
  }
}

/**
 * Top progressive blur + smooth background fade overlay for edge-to-edge scrolling threads.
 *
 * On Android 12+ (API 31+), renders a two-tier GPU [RenderEffect] blur (soft + deep) masked with
 * monotonic vertical alpha gradients so scrolled content gradually softens into a creamy frosted
 * haze before melting into the screen background behind the status bar. On API 26–30 or software
 * canvases, falls back to a smooth multi-stop background fade.
 */
private class TopEdgeBlurView(context: Context) : View(context) {
  private val density = context.resources.displayMetrics.density
  val capturePadPx: Int = (BLUR_EDGE_PAD_DP * density).roundToInt()
  private val scrimPaint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val softMaskPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    xfermode = PorterDuffXfermode(PorterDuff.Mode.DST_IN)
  }
  private val deepMaskPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    xfermode = PorterDuffXfermode(PorterDuff.Mode.DST_IN)
  }

  private var sourceView: View? = null
  private var statusBarTopPx = 0
  private var baseScreenBg: Int = AndroidNavigationChrome.paletteFor(context).screenBg

  private var sourceNode: RenderNode? = null
  private var softBlurNode: RenderNode? = null
  private var deepBlurNode: RenderNode? = null
  private var dirty = true
  private var isRecording = false
  private var pendingInvalidate = false
  private var recordedW = -1
  private var recordedH = -1
  private var recordedBg = 0

  private var maskShaderH = -1
  private var maskShaderStatusTop = -1
  private var scrimShaderH = -1
  private var scrimShaderStatusTop = -1
  private var scrimShaderBg = 0
  private var scrimShaderHasBlur = false

  init {
    isClickable = false
    isFocusable = false
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    visibility = View.GONE
  }

  fun setSourceView(view: View?) {
    if (sourceView === view) return
    sourceView = view
    markDirty()
  }

  fun setStatusBarTopPx(topPx: Int) {
    if (statusBarTopPx == topPx) return
    statusBarTopPx = topPx
    invalidate()
  }

  fun refreshTheme() {
    val nextBg = AndroidNavigationChrome.paletteFor(context).screenBg
    if (baseScreenBg == nextBg) return
    baseScreenBg = nextBg
    markDirty()
  }

  fun onSourceInvalidated() {
    if (visibility != View.VISIBLE || isRecording) return
    dirty = true
    if (pendingInvalidate || !isAttachedToWindow) return
    pendingInvalidate = true
    invalidate()
  }

  fun markDirty() {
    dirty = true
    pendingInvalidate = false
    if (visibility == View.VISIBLE && isAttachedToWindow) {
      invalidate()
    }
  }

  fun releaseNodes() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      sourceNode?.discardDisplayList()
      softBlurNode?.discardDisplayList()
      deepBlurNode?.discardDisplayList()
    }
    sourceNode = null
    softBlurNode = null
    deepBlurNode = null
    recordedW = -1
    recordedH = -1
    dirty = true
    pendingInvalidate = false
  }

  override fun onDraw(canvas: Canvas) {
    pendingInvalidate = false
    val w = width
    val h = height
    if (w <= 0 || h <= 0) return

    val hasBlur = drawProgressiveBlur(canvas, w, h)
    ensureScrimShader(h, hasBlur)
    canvas.drawRect(0f, 0f, w.toFloat(), h.toFloat(), scrimPaint)
  }

  private fun computeStops(h: Int): FloatArray {
    val sb = (statusBarTopPx.toFloat() / h).coerceIn(0.35f, 0.72f)
    val upperStatus = sb * 0.72f
    val midTail = (sb + (1f - sb) * 0.48f).coerceIn(sb + 0.08f, 0.88f)
    return floatArrayOf(0f, upperStatus, sb, midTail, 1f)
  }

  private fun ensureMaskShaders(h: Int) {
    if (maskShaderH == h && maskShaderStatusTop == statusBarTopPx) return
    maskShaderH = h
    maskShaderStatusTop = statusBarTopPx
    val stops = computeStops(h)
    softMaskPaint.shader = LinearGradient(
      0f, 0f, 0f, h.toFloat(),
      intArrayOf(
        Color.argb(0xFF, 0xFF, 0xFF, 0xFF),
        Color.argb(0xF5, 0xFF, 0xFF, 0xFF),
        Color.argb(0xB8, 0xFF, 0xFF, 0xFF),
        Color.argb(0x42, 0xFF, 0xFF, 0xFF),
        Color.argb(0x00, 0xFF, 0xFF, 0xFF),
      ),
      stops,
      Shader.TileMode.CLAMP,
    )
    deepMaskPaint.shader = LinearGradient(
      0f, 0f, 0f, h.toFloat(),
      intArrayOf(
        Color.argb(0xFF, 0xFF, 0xFF, 0xFF),
        Color.argb(0xD9, 0xFF, 0xFF, 0xFF),
        Color.argb(0x59, 0xFF, 0xFF, 0xFF),
        Color.argb(0x00, 0xFF, 0xFF, 0xFF),
        Color.argb(0x00, 0xFF, 0xFF, 0xFF),
      ),
      stops,
      Shader.TileMode.CLAMP,
    )
  }

  private fun ensureScrimShader(h: Int, hasBlur: Boolean) {
    if (
      scrimShaderH == h &&
      scrimShaderStatusTop == statusBarTopPx &&
      scrimShaderBg == baseScreenBg &&
      scrimShaderHasBlur == hasBlur
    ) return
    scrimShaderH = h
    scrimShaderStatusTop = statusBarTopPx
    scrimShaderBg = baseScreenBg
    scrimShaderHasBlur = hasBlur
    val rgb = baseScreenBg and 0x00FFFFFF
    val stops = computeStops(h)
    val alphas = if (hasBlur) {
      intArrayOf(0xF0, 0xC7, 0x73, 0x24, 0x00)
    } else {
      intArrayOf(0xF7, 0xE0, 0x99, 0x33, 0x00)
    }
    scrimPaint.shader = LinearGradient(
      0f, 0f, 0f, h.toFloat(),
      IntArray(alphas.size) { i -> rgb or (alphas[i] shl 24) },
      stops,
      Shader.TileMode.CLAMP,
    )
  }

  private fun drawProgressiveBlur(canvas: Canvas, w: Int, h: Int): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || !canvas.isHardwareAccelerated) return false
    val src = sourceView ?: return false
    if (!src.isLaidOut || src.width <= 0 || src.height <= 0) return false
    val captureH = h + capturePadPx
    // Re-entering a hardware WebView/SurfaceView/TextureView via draw() into an offscreen
    // RenderEffect RenderNode corrupts its compositor functor for that frame and causes blank flashes.
    if (hasOverlappingHardwareSurface(src, 0f, captureH.toFloat())) {
      dirty = true
      return false
    }
    if (!ensureRecordedNodes(src, w, h, captureH)) return false
    val softNode = softBlurNode ?: return false
    val deepNode = deepBlurNode ?: return false
    if (!softNode.hasDisplayList() || !deepNode.hasDisplayList()) return false

    ensureMaskShaders(h)
    val wf = w.toFloat()
    val hf = h.toFloat()

    val softLayer = canvas.saveLayer(0f, 0f, wf, hf, null)
    canvas.save()
    canvas.scale(1f / SCALE, 1f / SCALE)
    canvas.drawRenderNode(softNode)
    canvas.restore()
    canvas.drawRect(0f, 0f, wf, hf, softMaskPaint)
    canvas.restoreToCount(softLayer)

    val deepLayer = canvas.saveLayer(0f, 0f, wf, hf, null)
    canvas.save()
    canvas.scale(1f / SCALE, 1f / SCALE)
    canvas.drawRenderNode(deepNode)
    canvas.restore()
    canvas.drawRect(0f, 0f, wf, hf, deepMaskPaint)
    canvas.restoreToCount(deepLayer)
    return true
  }

  private fun isHardwareSurfaceView(view: View): Boolean =
    view is WebView || view is SurfaceView || view is TextureView

  private fun containsHardwareSurface(view: View): Boolean {
    if (view.visibility != View.VISIBLE || view.alpha <= 0f) return false
    if (isHardwareSurfaceView(view)) return true
    if (view is ViewGroup) {
      for (i in 0 until view.childCount) {
        if (containsHardwareSurface(view.getChildAt(i))) return true
      }
    }
    return false
  }

  private fun hasOverlappingHardwareSurface(
    view: View,
    clipTop: Float,
    clipBottom: Float,
  ): Boolean {
    if (view.visibility != View.VISIBLE || view.alpha <= 0f) return false
    val top = view.top + view.translationY
    val bottom = top + view.height
    if (bottom <= clipTop || top >= clipBottom) return false
    if (isHardwareSurfaceView(view)) return true
    if (view is ViewGroup) {
      val nextClipTop = clipTop - top + view.scrollY
      val nextClipBottom = clipBottom - top + view.scrollY
      for (i in 0 until view.childCount) {
        if (hasOverlappingHardwareSurface(view.getChildAt(i), nextClipTop, nextClipBottom)) {
          return true
        }
      }
    }
    return false
  }

  private fun drawVisibleSlice(
    canvas: Canvas,
    view: View,
    clipTop: Float,
    clipBottom: Float,
  ) {
    if (view.visibility != View.VISIBLE || view.alpha <= 0f) return
    val left = view.left + view.translationX
    val top = view.top + view.translationY
    val bottom = top + view.height
    if (bottom <= clipTop || top >= clipBottom) return
    if (isHardwareSurfaceView(view)) return

    if (view is ViewGroup && containsHardwareSurface(view)) {
      val save = canvas.save()
      canvas.translate(left, top)
      view.background?.draw(canvas)
      canvas.translate(-view.scrollX.toFloat(), -view.scrollY.toFloat())
      val nextClipTop = clipTop - top + view.scrollY
      val nextClipBottom = clipBottom - top + view.scrollY
      for (i in 0 until view.childCount) {
        drawVisibleSlice(canvas, view.getChildAt(i), nextClipTop, nextClipBottom)
      }
      canvas.restoreToCount(save)
      return
    }

    val save = canvas.save()
    canvas.translate(left, top)
    if (view.alpha < 1f) {
      canvas.saveLayerAlpha(
        0f,
        0f,
        view.width.toFloat(),
        view.height.toFloat(),
        (view.alpha * 255f).roundToInt(),
      )
    }
    view.draw(canvas)
    canvas.restoreToCount(save)
  }

  private fun ensureRecordedNodes(src: View, w: Int, h: Int, captureH: Int): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return false
    val nodeW = max(1, (w * SCALE).roundToInt())
    val nodeH = max(1, (captureH * SCALE).roundToInt())

    val srcNode = sourceNode ?: RenderNode("T3TopEdgeSource").also { sourceNode = it }
    val softNode = softBlurNode ?: RenderNode("T3TopEdgeSoftBlur").also { softBlurNode = it }
    val deepNode = deepBlurNode ?: RenderNode("T3TopEdgeDeepBlur").also { deepBlurNode = it }

    if (
      !dirty &&
      recordedW == nodeW &&
      recordedH == nodeH &&
      recordedBg == baseScreenBg &&
      srcNode.hasDisplayList() &&
      softNode.hasDisplayList() &&
      deepNode.hasDisplayList()
    ) {
      return true
    }
    if (isRecording) return softNode.hasDisplayList() && deepNode.hasDisplayList()

    val sizeChanged = recordedW != nodeW || recordedH != nodeH
    srcNode.setPosition(0, 0, nodeW, nodeH)
    if (sizeChanged || !softNode.hasDisplayList()) {
      softNode.setPosition(0, 0, nodeW, nodeH)
      val softR = max(1f, SOFT_BLUR_RADIUS_DP * density * SCALE)
      softNode.setRenderEffect(RenderEffect.createBlurEffect(softR, softR, Shader.TileMode.CLAMP))
    }
    if (sizeChanged || !deepNode.hasDisplayList()) {
      deepNode.setPosition(0, 0, nodeW, nodeH)
      val deepR = max(1f, DEEP_BLUR_RADIUS_DP * density * SCALE)
      deepNode.setRenderEffect(RenderEffect.createBlurEffect(deepR, deepR, Shader.TileMode.CLAMP))
    }

    isRecording = true
    try {
      val rc = srcNode.beginRecording(nodeW, nodeH)
      rc.drawColor(baseScreenBg)
      rc.scale(SCALE, SCALE)
      drawVisibleSlice(rc, src, 0f, captureH.toFloat())
    } catch (_: Throwable) {
      return false
    } finally {
      runCatching { srcNode.endRecording() }
      isRecording = false
    }

    try {
      val softRc = softNode.beginRecording(nodeW, nodeH)
      softRc.drawRenderNode(srcNode)
    } catch (_: Throwable) {
      return false
    } finally {
      runCatching { softNode.endRecording() }
    }

    try {
      val deepRc = deepNode.beginRecording(nodeW, nodeH)
      deepRc.drawRenderNode(srcNode)
    } catch (_: Throwable) {
      return false
    } finally {
      runCatching { deepNode.endRecording() }
    }

    recordedW = nodeW
    recordedH = nodeH
    recordedBg = baseScreenBg
    dirty = false
    return true
  }

  companion object {
    private const val SCALE = 0.5f
    private const val SOFT_BLUR_RADIUS_DP = 4f
    private const val DEEP_BLUR_RADIUS_DP = 11f
    private const val BLUR_EDGE_PAD_DP = 16f
  }
}
