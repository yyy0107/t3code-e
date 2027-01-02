package com.margelo.nitro.app.t3uikit

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.Drawable
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.view.accessibility.AccessibilityEvent
import android.view.animation.PathInterpolator
import androidx.core.view.AccessibilityDelegateCompat
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat.AccessibilityActionCompat
import androidx.dynamicanimation.animation.FloatValueHolder
import androidx.dynamicanimation.animation.SpringAnimation
import androidx.dynamicanimation.animation.SpringForce
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.core.callSync
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.NitroViewGroup
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState
import java.lang.ref.WeakReference
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

class HybridSwipeActionsView
private constructor(
  private val hostView: SwipeActionsHostView,
  override val nativeState: ViewState,
) : HybridSwipeActionsViewSpec(), NativeView, ViewOperations by nativeState {
  override var actions: Array<SwipeAction> = emptyArray()
    set(value) {
      field = value
      hostView.setStaticActions(value)
    }

  override var hasActions: Boolean = false
    set(value) {
      if (field == value) return
      field = value
      hostView.hasActions = value
    }

  override var compact: Boolean = false
    set(value) {
      if (field == value) return
      field = value
      hostView.compact = value
    }

  override var actionsBackground: String = ""
    set(value) {
      if (field == value) return
      field = value
      hostView.actionsBackgroundColor = parseCssColor(value)
    }

  override var labelColor: String = ""
    set(value) {
      if (field == value) return
      field = value
      hostView.labelTextColor = parseCssColor(value) ?: 0xFF8E8E93.toInt()
    }

  override var resetKey: String = ""
    set(value) {
      if (field == value) return
      field = value
      hostView.resetSnap()
    }

  override fun close() {
    hostView.closeAnimated()
  }

  override fun setActionProvider(provider: Callback<() -> Array<SwipeAction>>?) {
    hostView.actionProvider = provider
  }

  override fun setOnAction(listener: Callback<(id: String) -> Unit>?) {
    hostView.onAction = listener
  }

  init {
    nativeState.bind(this)
  }

  companion object : HybridSwipeActionsViewSpec.Companion {
    override fun constructor(): HybridSwipeActionsView {
      val host = SwipeActionsHostView(AndroidHost.context)
      return HybridSwipeActionsView(host, ViewState(host))
    }
  }
}

/**
 * Apple iOS trailing circular swipe action tray (matching HybridSwipeActionsView.swift):
 * swiping left reveals circular colored action buttons with caption labels underneath; releasing
 * settles into an open tray (one open row at a time) or triggers full-swipe primary action when
 * pulled past threshold, stretching the primary pill with a crisp haptic click.
 */
private class SwipeActionsHostView(context: Context) : NitroViewGroup(context) {
  private val density = resources.displayMetrics.density
  private val touchSlop = ViewConfiguration.get(context).scaledTouchSlop

  private val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val pillPaint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val labelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    textAlign = Paint.Align.CENTER
    typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
  }
  private val glyphPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    textAlign = Paint.Align.CENTER
    typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
  }
  private val pillRect = RectF()
  private val icons = HashMap<String, Drawable?>()

  private var resolvedActions: Array<SwipeAction> = emptyArray()
  private var actionsLoaded = false
  var hasActions: Boolean = false
  var compact: Boolean = false
  var actionsBackgroundColor: Int? = null
  var labelTextColor: Int = 0xFF8E8E93.toInt()
  var actionProvider: Callback<() -> Array<SwipeAction>>? = null
    set(value) {
      field = value
      actionsLoaded = false
    }
  var onAction: Callback<(id: String) -> Unit>? = null

  /** How far the content is shifted left (>= 0). */
  private var revealPx = 0f
  private var panStartReveal = 0f
  private var armed = false
  private var dragging = false
  private var dismissed = false
  private var pressedButtonIndex = -1
  private var downX = 0f
  private var downY = 0f
  private var velocityTracker: VelocityTracker? = null
  private var springAnim: SpringAnimation? = null
  private var dismissAnim: ValueAnimator? = null
  private var gapClose: GapClose? = null

  private val slotWidthPx get() = SLOT_WIDTH_DP * density
  private val actionsWidthPx get() = slotWidthPx * resolvedActions.size
  private val fullSwipeThresholdPx get() = max(actionsWidthPx + 44f * density, width * 0.58f)
  private val swipeEnabled
    get() = if (actionProvider != null) hasActions else hasActions || resolvedActions.isNotEmpty()

  fun setStaticActions(next: Array<SwipeAction>) {
    resolvedActions = next
    actionsLoaded = true
    if (next.isEmpty() && actionProvider == null) resetSnap()
  }

  private fun refreshLazyActions() {
    if (actionProvider != null && revealPx == 0f && !dragging && !dismissed) actionsLoaded = false
  }

  private fun ensureActionsLoaded() {
    if (actionsLoaded && resolvedActions.isNotEmpty()) return
    val provider = actionProvider ?: return
    val provided = runCatching { provider.callSync() }.getOrNull() ?: return
    resolvedActions = provided
    actionsLoaded = true
  }

  fun resetSnap() {
    dismissed = false
    gapClose = null
    springAnim?.cancel()
    springAnim = null
    dismissAnim?.cancel()
    dismissAnim = null
    armed = false
    dragging = false
    pressedButtonIndex = -1
    if (openRow?.get() === this) openRow = null
    actionsLoaded = actionProvider == null
    setReveal(0f)
  }

  fun closeAnimated() {
    armed = false
    dismissAnim?.cancel()
    dismissAnim = null
    dismissed = false
    pressedButtonIndex = -1
    if (openRow?.get() === this) openRow = null
    gapClose?.release(restore = true)
    gapClose = null
    settleTo(0f, 0f)
  }

  private inner class GapClose(private val list: ViewGroup, cell: View) : ViewTreeObserver.OnGlobalLayoutListener {
    private val rows = ArrayList<Pair<View, Int>>()
    private val height = cell.height.toFloat()
    private var progress = 0f
    private var slide: ValueAnimator? = null
    private var landed = false
    private val giveUp = Runnable { if (!landed && gapClose === this) closeAnimated() else release(restore = false) }

    init {
      for (i in 0 until list.childCount) {
        val row = list.getChildAt(i)
        if (row !== cell && row.top >= cell.bottom) rows += row to row.top
      }
      slide = animateProgress(1f) { if (landed) release(restore = false) }
      list.viewTreeObserver.addOnGlobalLayoutListener(this)
      list.postDelayed(giveUp, GAP_GIVE_UP_MS)
    }

    private fun animateProgress(to: Float, onEnd: () -> Unit): ValueAnimator =
      ValueAnimator.ofFloat(progress, to).apply {
        duration = GAP_CLOSE_MS
        interpolator = APPLE_EASE
        addUpdateListener {
          progress = it.animatedValue as Float
          place()
        }
        addListener(object : AnimatorListenerAdapter() {
          var cancelled = false
          override fun onAnimationCancel(animation: Animator) { cancelled = true }
          override fun onAnimationEnd(animation: Animator) { if (!cancelled) onEnd() }
        })
        start()
      }

    private fun place() {
      rows.removeAll { (row, _) ->
        // The list reuses the view for another row, and nothing else clears its translation.
        val left = row.parent !== list
        if (left) row.translationY = 0f
        left
      }
      if (!landed && rows.any { (row, top) -> row.top != top }) {
        landed = true
        list.removeCallbacks(giveUp)
        rows.removeAll { (row, top) ->
          val unmoved = row.top == top
          if (unmoved) row.translationY = 0f
          unmoved
        }
      }
      for ((row, top) in rows) row.translationY = top - height * progress - row.top
    }

    override fun onGlobalLayout() {
      place()
      if (progress >= 1f && landed) release(restore = false)
    }

    fun release(restore: Boolean) {
      list.removeCallbacks(giveUp)
      if (list.viewTreeObserver.isAlive) list.viewTreeObserver.removeOnGlobalLayoutListener(this)
      slide?.cancel()
      slide = null
      if (gapClose === this) gapClose = null
      if (restore) {
        // Back to where the list has the rows by now: it may have scrolled since the swipe.
        val offsets = rows.map { (row, _) -> row to row.translationY }
        ValueAnimator.ofFloat(1f, 0f).apply {
          duration = GAP_CLOSE_MS
          interpolator = APPLE_EASE
          addUpdateListener { anim ->
            val remaining = anim.animatedValue as Float
            for ((row, offset) in offsets) row.translationY = offset * remaining
          }
          start()
        }
      } else {
        for ((row, _) in rows) row.translationY = 0f
      }
      rows.clear()
    }
  }

  private fun closeGap() {
    var cell: View = this
    var list = parent as? ViewGroup
    while (list != null && !list.javaClass.name.endsWith("RecyclerView")) {
      cell = list
      list = list.parent as? ViewGroup
    }
    if (list == null) return
    gapClose?.release(restore = false)
    gapClose = GapClose(list, cell)
  }

  private fun setReveal(next: Float) {
    val clamped = next.coerceAtLeast(0f)
    if (revealPx == clamped) return
    revealPx = clamped
    for (i in 0 until childCount) {
      getChildAt(i).translationX = -clamped
    }
    invalidate()
  }

  private fun settleTo(target: Float, velocityPxPerSec: Float) {
    springAnim?.cancel()
    if (abs(revealPx - target) < 0.5f) {
      setReveal(target)
      return
    }
    val anim = SpringAnimation(FloatValueHolder(revealPx)).apply {
      setStartVelocity(-velocityPxPerSec)
      spring = SpringForce(target).apply {
        stiffness = 380f
        dampingRatio = 0.86f
      }
      addUpdateListener { _, value, _ -> setReveal(value) }
    }
    springAnim = anim
    anim.start()
  }

  private fun commitFullSwipe() {
    val primary = resolvedActions.firstOrNull() ?: return
    if (primary.fullSwipe == "none") {
      settleTo(actionsWidthPx, 0f)
      return
    }
    if (primary.menu.isNotEmpty()) {
      settleTo(0f, 0f)
      showMenu(primary)
      return
    }
    if (primary.fullSwipe == "close") {
      closeAnimated()
      onAction?.callAndForget(primary.id)
      return
    }
    springAnim?.cancel()
    dismissed = true
    if (openRow?.get() === this) openRow = null
    val target = max(revealPx, width.toFloat())
    dismissAnim = ValueAnimator.ofFloat(revealPx, target).apply {
      duration = 220L
      interpolator = APPLE_EASE
      addUpdateListener { setReveal(it.animatedValue as Float) }
      addListener(object : AnimatorListenerAdapter() {
        var cancelled = false
        override fun onAnimationCancel(animation: Animator) { cancelled = true }
        override fun onAnimationEnd(animation: Animator) {
          if (cancelled || !dismissed) return
          closeGap()
          onAction?.callAndForget(primary.id)
        }
      })
      start()
    }
  }

  private fun setArmed(next: Boolean) {
    if (armed == next) return
    armed = next
    performHapticFeedback(
      when {
        Build.VERSION.SDK_INT < 34 -> HapticFeedbackConstants.CLOCK_TICK
        next -> HapticFeedbackConstants.GESTURE_THRESHOLD_ACTIVATE
        else -> HapticFeedbackConstants.GESTURE_THRESHOLD_DEACTIVATE
      },
    )
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    if (openRow?.get() === this) openRow = null
    gapClose = null
    springAnim?.cancel()
    dismissAnim?.cancel()
    // A row scrolled away mid-swipe can come back without a new resetKey.
    if (!dismissed) setReveal(0f)
  }

  override fun dispatchDraw(canvas: Canvas) {
    if (revealPx > 0.5f && !dismissed && resolvedActions.isNotEmpty()) {
      drawTrailingTray(canvas)
    }
    super.dispatchDraw(canvas)
  }

  private fun progress(value: Float, from: Float, to: Float): Float {
    if (to <= from) return if (value >= to) 1f else 0f
    return ((value - from) / (to - from)).coerceIn(0f, 1f)
  }

  private fun drawTrailingTray(canvas: Canvas) {
    val h = height.toFloat()
    val w = width.toFloat()
    if (h <= 0f || w <= 0f) return

    actionsBackgroundColor?.let { bg ->
      bgPaint.color = bg
      canvas.drawRect(w - revealPx, 0f, w, h, bgPaint)
    }

    val totalW = actionsWidthPx
    val threshold = fullSwipeThresholdPx
    val isCompact = compact || h < (CIRCLE_DP + LABEL_OFFSET_DP * 2 + LABEL_HEIGHT_DP) * density
    val circle = (if (isCompact) COMPACT_CIRCLE_DP else CIRCLE_DP) * density
    val showsLabel = !isCompact || h >= circle + 12f * density
    val labelH = LABEL_HEIGHT_DP * density
    val stackH = circle + if (showsLabel) labelH else 0f
    val circleTop = ((h - stackH) / 2f).roundToInt().toFloat()
    val stretch = max(revealPx - totalW, 0f)
    val fullProg = progress(revealPx, totalW, threshold + 20f * density)
    val armedProg = progress(revealPx, threshold, threshold + 20f * density)
    val trayLeft = w - max(revealPx, totalW) + max(totalW - revealPx, 0f)
    val single = resolvedActions.size == 1

    canvas.save()
    canvas.clipRect(w - revealPx, 0f, w, h)

    // Draw secondary buttons first so the stretching primary pill glides cleanly over them.
    for (index in resolvedActions.lastIndex downTo 0) {
      val action = resolvedActions[index]
      val primary = index == 0
      val entry = if (primary && !single) {
        progress(revealPx, slotWidthPx * 0.55f, totalW * 0.85f)
      } else {
        progress(revealPx, 8f * density, slotWidthPx * 0.72f)
      }
      val alphaFactor = if (primary) entry else entry * (1f - fullProg)
      if (alphaFactor <= 0.01f) continue

      val pressedFactor = if (pressedButtonIndex == index) 0.72f else 1f
      val effectiveAlpha = (alphaFactor * pressedFactor * 255f).roundToInt().coerceIn(0, 255)
      val scale = 0.78f + 0.22f * entry
      val slotX = trayLeft + slotWidthPx * index + 18f * density * (1f - entry) - (if (primary) 0f else stretch)
      val circleLeft = slotX + (slotWidthPx - circle) / 2f
      val pillStretch = if (primary) stretch else 0f

      val pillLeft = circleLeft - pillStretch
      val pillWidth = circle + pillStretch
      val cx = pillLeft + pillWidth / 2f
      val cy = circleTop + circle / 2f

      canvas.save()
      canvas.scale(scale, scale, cx, cy)

      val fillColor = parseCssColor(action.fill) ?: 0xFF3F3F46.toInt()
      pillPaint.color = fillColor
      pillPaint.alpha = ((Color.alpha(fillColor) / 255f) * effectiveAlpha).roundToInt().coerceIn(0, 255)
      pillRect.set(pillLeft, circleTop, pillLeft + pillWidth, circleTop + circle)
      canvas.drawRoundRect(pillRect, circle / 2f, circle / 2f, pillPaint)

      val iconColor = parseCssColor(action.iconColor) ?: Color.WHITE
      val glyph = (if (isCompact) COMPACT_ICON_DP else ICON_DP) * density
      val iconCenterX = circleLeft - pillStretch * (0.5f + armedProg * 0.5f) + circle / 2f
      val icon = pierreIcon(action.systemImage)
      if (icon != null) {
        val half = (glyph + 2f * glyph * 3f / 24f) / 2f
        icon.setBounds(
          (iconCenterX - half).roundToInt(),
          (cy - half).roundToInt(),
          (iconCenterX + half).roundToInt(),
          (cy + half).roundToInt(),
        )
        icon.setTint(iconColor)
        icon.alpha = effectiveAlpha
        icon.draw(canvas)
      } else if (action.title.isNotEmpty()) {
        glyphPaint.color = iconColor
        glyphPaint.alpha = effectiveAlpha
        glyphPaint.textSize = 13f * density
        canvas.drawText(
          action.title.take(1).uppercase(),
          iconCenterX,
          cy - (glyphPaint.descent() + glyphPaint.ascent()) / 2f,
          glyphPaint,
        )
      }

      if (showsLabel && action.title.isNotEmpty()) {
        val labelFade = if (primary) {
          1f - progress(revealPx, threshold - 24f * density, threshold)
        } else {
          1f - progress(stretch, 0f, slotWidthPx - circle)
        }
        val labelAlpha = (effectiveAlpha * labelFade).roundToInt().coerceIn(0, 255)
        if (labelAlpha > 2) {
          labelPaint.color = labelTextColor
          labelPaint.alpha = labelAlpha
          labelPaint.textSize = 10f * density
          val labelY = circleTop + circle + (if (isCompact) 0f else LABEL_OFFSET_DP * density) - labelPaint.ascent()
          val labelCenterX = slotX + slotWidthPx / 2f - pillStretch * 0.5f
          canvas.drawText(action.title, labelCenterX, labelY, labelPaint)
        }
      }
      canvas.restore()
    }
    canvas.restore()
  }

  private fun trayButtonIndexAt(x: Float): Int {
    if (revealPx <= 1f || resolvedActions.isEmpty()) return -1
    val trayStart = width - revealPx
    if (x < trayStart) return -1
    val index = ((x - trayStart) / slotWidthPx).toInt()
    return if (index in resolvedActions.indices) index else -1
  }

  override fun onInterceptTouchEvent(event: MotionEvent): Boolean {
    if (!swipeEnabled || dismissed) return false
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        refreshLazyActions()
        downX = event.x
        downY = event.y
        dragging = false
        if (revealPx > 0.5f) {
          // Intercept taps anywhere on an open row (tray buttons or content cover to close).
          return true
        }
      }
      MotionEvent.ACTION_MOVE -> {
        val dx = event.x - downX
        val dy = event.y - downY
        if (abs(dx) > touchSlop && abs(dx) > abs(dy) * 1.15f && (dx < 0f || revealPx > 0f)) {
          ensureActionsLoaded()
          if (resolvedActions.isNotEmpty()) {
            startDrag()
            return true
          }
        }
      }
    }
    return false
  }

  private fun startDrag() {
    springAnim?.cancel()
    dismissAnim?.cancel()
    dragging = true
    panStartReveal = revealPx
    pressedButtonIndex = -1
    openRow?.get()?.takeIf { it !== this }?.closeAnimated()
    openRow = WeakReference(this)
    parent?.requestDisallowInterceptTouchEvent(true)
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (!swipeEnabled || dismissed) return false
    if (velocityTracker == null) velocityTracker = VelocityTracker.obtain()
    velocityTracker?.addMovement(event)
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        refreshLazyActions()
        downX = event.x
        downY = event.y
        dragging = false
        pressedButtonIndex = trayButtonIndexAt(event.x)
        if (pressedButtonIndex >= 0) invalidate()
        return true
      }
      MotionEvent.ACTION_MOVE -> {
        val dx = event.x - downX
        val dy = event.y - downY
        if (!dragging && abs(dx) > touchSlop && abs(dx) > abs(dy)) {
          ensureActionsLoaded()
          if (resolvedActions.isNotEmpty()) startDrag()
        }
        if (dragging) {
          val maxLimit = if (resolvedActions.firstOrNull()?.fullSwipe == "none") actionsWidthPx else width.toFloat()
          val raw = panStartReveal - dx
          val next = raw.coerceIn(0f, maxLimit)
          setReveal(next)
          setArmed(resolvedActions.firstOrNull()?.fullSwipe != "none" && revealPx >= fullSwipeThresholdPx)
          return true
        }
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        parent?.requestDisallowInterceptTouchEvent(false)
        val vt = velocityTracker
        vt?.computeCurrentVelocity(1000)
        val vx = vt?.xVelocity ?: 0f
        vt?.recycle()
        velocityTracker = null

        val tappedBtn = pressedButtonIndex
        pressedButtonIndex = -1
        invalidate()

        if (!dragging) {
          if (event.actionMasked == MotionEvent.ACTION_UP && revealPx > 0.5f) {
            val hit = trayButtonIndexAt(event.x)
            if (hit >= 0 && hit == tappedBtn) {
              val action = resolvedActions[hit]
              if (action.menu.isNotEmpty()) {
                showMenu(action)
              } else {
                closeAnimated()
                onAction?.callAndForget(action.id)
              }
            } else {
              closeAnimated()
            }
            return true
          }
          return false
        }

        dragging = false
        val primaryCanFullSwipe = resolvedActions.firstOrNull()?.fullSwipe != "none"
        if (event.actionMasked == MotionEvent.ACTION_UP && primaryCanFullSwipe && revealPx >= fullSwipeThresholdPx) {
          setArmed(false)
          commitFullSwipe()
          return true
        }
        setArmed(false)
        val projected = revealPx - vx * 0.05f
        val opens = event.actionMasked == MotionEvent.ACTION_UP &&
          (if (panStartReveal > 0f) projected >= actionsWidthPx * 0.58f else projected > actionsWidthPx * 0.42f)
        if (!opens && openRow?.get() === this) openRow = null
        settleTo(if (opens) actionsWidthPx else 0f, vx)
        return true
      }
    }
    return dragging || revealPx > 0.5f
  }

  private fun showMenu(action: SwipeAction) {
    T3Menu.show(
      this,
      contextMenuSections(action.menu.toList()),
      title = action.menuTitle,
      gravity = Gravity.END,
      contextMenu = true,
      onDismiss = { closeAnimated() },
    ) { id ->
      closeAnimated()
      onAction?.callAndForget(id)
    }
  }

  private val rowAccessibility = object : AccessibilityDelegateCompat() {
    override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfoCompat) {
      super.onInitializeAccessibilityNodeInfo(host, info)
      if (!swipeEnabled) return
      refreshLazyActions()
      ensureActionsLoaded()
      for ((id, action) in accessibilityActionIds.zip(resolvedActions)) {
        info.addAction(AccessibilityActionCompat(id, action.accessibilityLabel.ifEmpty { action.title }))
      }
    }

    override fun performAccessibilityAction(host: View, id: Int, args: Bundle?): Boolean {
      val action = resolvedActions.getOrNull(accessibilityActionIds.indexOf(id))
      if (action == null || !swipeEnabled) return super.performAccessibilityAction(host, id, args)
      if (action.menu.isNotEmpty()) showMenu(action) else onAction?.callAndForget(action.id)
      return true
    }
  }

  private fun attachRowAccessibility() {
    fun tappable(view: View): View? {
      if (view.isClickable) return view
      if (view !is ViewGroup) return null
      return (0 until view.childCount).firstNotNullOfOrNull { tappable(view.getChildAt(it)) }
    }
    val row = (0 until childCount).firstNotNullOfOrNull { tappable(getChildAt(it)) } ?: return
    if (ViewCompat.getAccessibilityDelegate(row) !== rowAccessibility) {
      ViewCompat.setAccessibilityDelegate(row, rowAccessibility)
    }
  }

  override fun addChildrenForAccessibility(outChildren: ArrayList<View>) {
    attachRowAccessibility()
    super.addChildrenForAccessibility(outChildren)
  }

  override fun onRequestSendAccessibilityEvent(child: View, event: AccessibilityEvent): Boolean {
    attachRowAccessibility()
    return super.onRequestSendAccessibilityEvent(child, event)
  }

  private fun pierreIcon(systemImage: String): Drawable? {
    val name = T3Menu.menuIcon(systemImage) ?: return null
    return icons.getOrPut(name) {
      val id = resources.getIdentifier(name, "drawable", context.packageName)
      if (id == 0) null else resources.getDrawable(id, context.theme)?.mutate()
    }
  }

  private companion object {
    var openRow: WeakReference<SwipeActionsHostView>? = null
    val accessibilityActionIds = listOf(
      androidx.core.R.id.accessibility_custom_action_0,
      androidx.core.R.id.accessibility_custom_action_1,
      androidx.core.R.id.accessibility_custom_action_2,
    )
    const val SLOT_WIDTH_DP = 58f
    const val CIRCLE_DP = 36f
    const val COMPACT_CIRCLE_DP = 28f
    const val ICON_DP = 15f
    const val COMPACT_ICON_DP = 13f
    const val LABEL_HEIGHT_DP = 14f
    const val LABEL_OFFSET_DP = 2f
    const val GAP_CLOSE_MS = 300L
    const val GAP_GIVE_UP_MS = 4000L
    val APPLE_EASE = PathInterpolator(0.32f, 0.72f, 0f, 1f)
  }
}

internal fun parseCssColor(raw: String?): Int? {
  if (raw.isNullOrBlank()) return null
  val text = raw.trim()
  return try {
    when {
      text.length == 9 && text.startsWith("#") ->
        Color.parseColor("#${text.substring(7, 9)}${text.substring(1, 7)}")
      text.length == 4 && text.startsWith("#") ->
        Color.parseColor("#${text[1]}${text[1]}${text[2]}${text[2]}${text[3]}${text[3]}")
      text.startsWith("#") -> Color.parseColor(text)
      text.startsWith("rgb", ignoreCase = true) -> {
        val inner = text.substringAfter("(").substringBefore(")").split(",")
        if (inner.size < 3) null
        else {
          val r = inner[0].trim().toDouble().toInt().coerceIn(0, 255)
          val g = inner[1].trim().toDouble().toInt().coerceIn(0, 255)
          val b = inner[2].trim().toDouble().toInt().coerceIn(0, 255)
          val a = if (inner.size >= 4) (inner[3].trim().toDouble() * 255.0).toInt().coerceIn(0, 255) else 255
          Color.argb(a, r, g, b)
        }
      }
      else -> Color.parseColor(text)
    }
  } catch (_: Throwable) {
    null
  }
}
