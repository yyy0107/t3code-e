package com.margelo.nitro.app.t3uikit

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.view.ViewTreeObserver
import android.view.animation.DecelerateInterpolator
import android.view.animation.OvershootInterpolator
import android.view.animation.PathInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.PopupWindow
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.margelo.nitro.navigation.AndroidNavigationChrome
import com.margelo.nitro.navigation.LiquidGlassSurface
import com.margelo.nitro.renderer.PressHighlightDrawable
import com.margelo.nitro.renderer.PressShape
import org.json.JSONObject
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** One row of a [T3Menu]. A row with [children] opens them as a submenu in place. */
internal data class T3MenuItem(
  val id: String,
  val title: String,
  val subtitle: String? = null,
  /** An SF Symbol name; rows whose symbol has an Android drawable show it on the trailing edge like iOS UIMenu. */
  val systemImage: String? = null,
  val destructive: Boolean = false,
  val disabled: Boolean = false,
  val checked: Boolean = false,
  /** Toggles its check in place and leaves the menu open. */
  val keepsOpen: Boolean = false,
  val children: List<T3MenuSection> = emptyList(),
)

/** Rows drawn together, with an optional heading and an iOS section band from the section above. */
internal data class T3MenuSection(val title: String? = null, val items: List<T3MenuItem>)

/**
 * Apple iOS 26 UIMenu / Context Menu on Android:
 * frosted Liquid Glass card with specular rim highlight, leading checkmarks, trailing glyph icons,
 * crisp 0.5dp hairlines between items, translucent section bands, spring scale-in from anchor,
 * and zero Material ripples or garish selected-row pill backgrounds.
 */
internal class T3Menu private constructor(
  private val anchor: View,
  private val title: String?,
  private val gravity: Int,
  private val contextMenu: Boolean,
  private val onSelect: (String) -> Unit,
  private val onDismiss: (() -> Unit)?,
) {
  private val context: Context = anchor.context
  private val style = T3MenuStyle.resolve(context)
  private val density = context.resources.displayMetrics.density
  private fun dp(value: Float) = (value * density).roundToInt()

  private val scrim = View(context)
  private val cardSlot = FrameLayout(context).apply {
    clipChildren = false
    clipToPadding = false
  }
  private val card = FrameLayout(context)
  private val root = object : FrameLayout(context) {
    init {
      clipChildren = false
      clipToPadding = false
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
      if (event.actionMasked == MotionEvent.ACTION_DOWN) dismiss()
      return true
    }
  }
  private val popup = PopupWindow(root, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT, true)
  private val levels = ArrayList<View>()
  private var cardWidth = 0
  private var maxCardHeight = 0
  private var above = false
  private var dismissing = false
  private var heightAnimator: ValueAnimator? = null

  private fun show(sections: List<T3MenuSection>) {
    // Otherwise the keyboard returns to a page's field as the menu closes. A composer keeps it.
    anchor.rootView.findFocus()?.let(KeyboardInsetHostView::pageAround)?.releaseKeyboard()
    val display = Rect()
    anchor.getWindowVisibleDisplayFrame(display)
    val location = IntArray(2)
    anchor.getLocationInWindow(location)
    val anchorScreen = IntArray(2)
    anchor.getLocationOnScreen(anchorScreen)
    val edge = dp(10f)
    val gap = dp(6f)
    val maxWidth = min(dp(276f), display.width() - 2 * edge)

    val first = buildLevel(sections, header = title, submenu = false)
    val all = ArrayList<View>()
    fun collect(level: View, entries: List<T3MenuSection>) {
      all += level
      for (item in entries.flatMap { it.items }) {
        if (item.children.isNotEmpty()) collect(buildLevel(item.children, item.title, submenu = true), item.children)
      }
    }
    collect(first, sections)
    val unspecified = View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
    cardWidth = all.maxOf { it.measure(unspecified, unspecified); it.measuredWidth }
      .coerceIn(min(dp(216f), maxWidth), maxWidth)
    val heights = all.map { measuredHeight(it) }
    val contentHeight = heights.max()
    val firstHeight = heights.first()

    val anchorTop = location[1]
    val anchorBottom = anchorTop + anchor.height
    val spaceBelow = display.bottom - anchorBottom - gap - edge
    val spaceAbove = anchorTop - display.top - gap - edge
    above = firstHeight > spaceBelow && spaceAbove > spaceBelow
    // Fits on neither side: it covers its row and uses the whole window, also over a keyboard.
    val bars = ViewCompat.getRootWindowInsets(anchor)?.getInsets(WindowInsetsCompat.Type.systemBars())
    val windowTop = max(display.top, bars?.top ?: 0) + edge
    val windowBottom = max(display.bottom, anchor.rootView.height - (bars?.bottom ?: 0)) - edge
    val covers = firstHeight > max(spaceBelow, spaceAbove)
    if (covers) above = false
    maxCardHeight =
      min(contentHeight, if (covers) windowBottom - windowTop else if (above) spaceAbove else spaceBelow)

    val anchorStart = location[0] + if (gravity == Gravity.START) 0 else anchor.width - cardWidth
    val x = anchorStart.coerceIn(display.left + edge, display.right - edge - cardWidth)
    val cardTop =
      when {
        covers -> min(anchorBottom + gap, windowBottom - maxCardHeight).coerceAtLeast(windowTop)
        above -> anchorTop - gap - maxCardHeight
        else -> anchorBottom + gap
      }
    val targetScreenX = (anchorScreen[0] - location[0]) + x
    val targetScreenY = (anchorScreen[1] - location[1]) + cardTop

    val scrimColor = when {
      contextMenu && style.dark -> 0x6E000000.toInt()
      contextMenu -> 0x3D000000
      style.dark -> 0x45000000
      else -> 0x22000000
    }
    scrim.setBackgroundColor(scrimColor)
    root.addView(
      scrim,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT),
    )

    val radiusPx = dp(20f).toFloat()
    card.background = LiquidGlassSurface.GlassDrawable(
      dark = style.dark,
      density = density,
      cornerRadiusPx = radiusPx,
      elevated = true,
    )
    // Drawn above child ScrollViews so the card always has a crisp outer edge against any surface.
    card.foreground = GradientDrawable().apply {
      shape = GradientDrawable.RECTANGLE
      cornerRadius = radiusPx
      setColor(Color.TRANSPARENT)
      setStroke(
        maxOf(1, (1f * density).roundToInt()),
        if (style.dark) 0x3AFFFFFF else 0x26000000,
      )
    }
    card.isClickable = true
    card.outlineProvider = object : ViewOutlineProvider() {
      override fun getOutline(view: View, outline: android.graphics.Outline) {
        outline.setRoundRect(0, 0, view.width, view.height, radiusPx)
      }
    }
    card.clipToOutline = true
    card.elevation = dp(20f).toFloat()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      // Android scales outline shadow colors by theme spot/ambientShadowAlpha; keep full black here.
      card.outlineAmbientShadowColor = Color.BLACK
      card.outlineSpotShadowColor = Color.BLACK
    }
    cardSlot.addView(
      card,
      FrameLayout.LayoutParams(cardWidth, min(firstHeight, maxCardHeight)).apply {
        this.gravity = if (above) Gravity.BOTTOM else Gravity.TOP
      },
    )
    root.addView(
      cardSlot,
      FrameLayout.LayoutParams(cardWidth, maxCardHeight).apply {
        leftMargin = x
        topMargin = cardTop
      },
    )
    push(first, animate = false)

    root.viewTreeObserver.addOnPreDrawListener(object : ViewTreeObserver.OnPreDrawListener {
      override fun onPreDraw(): Boolean {
        root.viewTreeObserver.removeOnPreDrawListener(this)
        val rootScreen = IntArray(2)
        root.getLocationOnScreen(rootScreen)
        val adjustedX = targetScreenX - rootScreen[0]
        val adjustedY = targetScreenY - rootScreen[1]
        val lp = cardSlot.layoutParams as FrameLayout.LayoutParams
        if (lp.leftMargin != adjustedX || lp.topMargin != adjustedY) {
          lp.leftMargin = adjustedX
          lp.topMargin = adjustedY
          cardSlot.layoutParams = lp
          return false
        }
        return true
      }
    })

    val hostRoot = anchor.rootView
    popup.width = hostRoot.width.takeIf { it > 0 } ?: ViewGroup.LayoutParams.MATCH_PARENT
    popup.height = hostRoot.height.takeIf { it > 0 } ?: ViewGroup.LayoutParams.MATCH_PARENT
    popup.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
    popup.isOutsideTouchable = true
    // Otherwise the keyboard closes, and the composer slides away from the menu it opened.
    popup.inputMethodMode = PopupWindow.INPUT_METHOD_NOT_NEEDED
    popup.isClippingEnabled = false
    popup.animationStyle = 0
    popup.setOnDismissListener {
      heightAnimator?.cancel()
      onDismiss?.invoke()
    }
    popup.showAtLocation(anchor, Gravity.NO_GRAVITY, 0, 0)

    scrim.alpha = 0f
    scrim.animate()
      .alpha(1f)
      .setDuration(200L)
      .setInterpolator(DecelerateInterpolator())
      .start()

    card.pivotX = if (gravity == Gravity.START) dp(24f).toFloat() else (cardWidth - dp(24f)).toFloat()
    val cardHeight = min(firstHeight, maxCardHeight)
    card.pivotY = if (above) cardHeight.toFloat() else (anchorBottom - cardTop).coerceIn(0, cardHeight).toFloat()
    card.alpha = 0f
    card.scaleX = 0.84f
    card.scaleY = 0.84f
    card.animate()
      .alpha(1f)
      .scaleX(1f)
      .scaleY(1f)
      .setDuration(240L)
      .setInterpolator(SPRING_OPEN)
      .start()
  }

  fun dismiss() {
    if (dismissing) return
    dismissing = true
    scrim.animate().cancel()
    scrim.animate()
      .alpha(0f)
      .setDuration(140L)
      .setInterpolator(APPLE_EASE)
      .start()
    card.animate().cancel()
    card.animate()
      .alpha(0f)
      .scaleX(0.92f)
      .scaleY(0.92f)
      .setDuration(140L)
      .setInterpolator(APPLE_EASE)
      .withEndAction { runCatching { popup.dismiss() } }
      .start()
  }

  private fun select(item: T3MenuItem) {
    dismiss()
    onSelect(item.id)
  }

  private fun push(level: View, animate: Boolean) {
    val previous = levels.lastOrNull()
    levels += level
    card.addView(level, FrameLayout.LayoutParams(cardWidth, ViewGroup.LayoutParams.MATCH_PARENT))
    if (!animate || previous == null) return
    level.translationX = cardWidth.toFloat()
    level.animate().translationX(0f).setDuration(280L).setInterpolator(APPLE_EASE).start()
    previous.animate()
      .translationX(-cardWidth * 0.28f)
      .alpha(0f)
      .setDuration(280L)
      .setInterpolator(APPLE_EASE)
      .withEndAction { previous.visibility = View.INVISIBLE }
      .start()
    resizeCard(level)
  }

  private fun pop() {
    if (levels.size < 2) return
    val top = levels.removeAt(levels.lastIndex)
    val previous = levels.last()
    previous.visibility = View.VISIBLE
    previous.animate().translationX(0f).alpha(1f).setDuration(260L).setInterpolator(APPLE_EASE).start()
    top.animate()
      .translationX(cardWidth.toFloat())
      .setDuration(260L)
      .setInterpolator(APPLE_EASE)
      .withEndAction { card.removeView(top) }
      .start()
    resizeCard(previous)
  }

  private fun measuredHeight(level: View): Int {
    level.measure(
      View.MeasureSpec.makeMeasureSpec(cardWidth, View.MeasureSpec.EXACTLY),
      View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED),
    )
    return level.measuredHeight
  }

  private fun resizeCard(level: View) {
    val target = min(measuredHeight(level), maxCardHeight)
    val params = card.layoutParams
    heightAnimator?.cancel()
    heightAnimator = ValueAnimator.ofInt(params.height, target).apply {
      duration = 260L
      interpolator = APPLE_EASE
      addUpdateListener {
        params.height = it.animatedValue as Int
        card.layoutParams = params
      }
      start()
    }
  }

  private fun buildLevel(sections: List<T3MenuSection>, header: String?, submenu: Boolean): View {
    val list = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
    }
    val allRows = sections.flatMap { it.items }
    val reserveCheckSlot = allRows.any { it.checked || it.keepsOpen }
    if (submenu) {
      list.addView(backRow(header ?: ""))
      list.addView(sectionBand())
    } else if (!header.isNullOrEmpty()) {
      list.addView(heading(header))
      list.addView(hairline())
    }
    var addedSection = false
    sections.forEach { section ->
      if (section.items.isEmpty()) return@forEach
      if (addedSection) list.addView(sectionBand())
      addedSection = true
      section.title?.takeIf { it.isNotEmpty() }?.let {
        list.addView(heading(it))
        list.addView(hairline())
      }
      section.items.forEachIndexed { itemIdx, item ->
        if (itemIdx > 0) list.addView(hairline())
        list.addView(row(item, reserveCheckSlot))
      }
    }
    return ScrollView(context).apply {
      // Crisp elevated surface backing so submenus cover their parent cleanly and pop off dimmed content.
      setBackgroundColor(if (style.dark) 0xFA2E2E35.toInt() else 0xFCFFFFFF.toInt())
      isVerticalScrollBarEnabled = false
      overScrollMode = View.OVER_SCROLL_NEVER
      addView(list)
    }
  }

  private fun row(item: T3MenuItem, reserveCheckSlot: Boolean): View {
    var checked = item.checked
    val row = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = dp(44f)
      setPadding(dp(14f), dp(9f), dp(14f), dp(9f))
      isEnabled = !item.disabled
      alpha = if (item.disabled) 0.38f else 1f
      contentDescription = item.title
    }
    val checkView = ImageView(context)
    val titleView = text(item.title, 15.5f, style.foreground, medium = false).apply {
      maxLines = 2
      ellipsize = TextUtils.TruncateAt.END
    }

    fun paint() {
      val color = if (item.destructive) style.danger else style.foreground
      titleView.setTextColor(color)
      row.isSelected = checked
      if (reserveCheckSlot) {
        if (checked) {
          checkView.setImageDrawable(drawable("ic_pierre_check"))
          checkView.imageTintList = ColorStateList.valueOf(if (item.destructive) style.danger else style.foreground)
          checkView.visibility = View.VISIBLE
        } else {
          checkView.visibility = View.INVISIBLE
        }
      }
    }

    if (reserveCheckSlot) {
      row.addView(checkView, iconParams(16f, start = 0f, end = 8f))
    }
    val labels = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    labels.addView(titleView)
    item.subtitle?.takeIf { it.isNotEmpty() }?.let {
      labels.addView(
        text(it, 12.5f, style.muted, medium = false).apply {
          maxLines = 2
          ellipsize = TextUtils.TruncateAt.END
          setPadding(0, dp(1.5f), 0, 0)
        },
      )
    }
    row.addView(labels, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    menuIcon(item.systemImage)?.let { name ->
      val icon = ImageView(context).apply {
        setImageDrawable(drawable(name))
        imageTintList = ColorStateList.valueOf(if (item.destructive) style.danger else style.foreground)
      }
      row.addView(icon, iconParams(18f, start = 12f, end = 0f))
    }
    if (item.children.isNotEmpty()) {
      val chevron = ImageView(context).apply {
        setImageDrawable(drawable("ic_pierre_chevron_flat"))
        imageTintList = ColorStateList.valueOf(style.muted)
      }
      row.addView(chevron, iconParams(16f, start = 6f, end = 0f))
    }
    paint()

    if (!item.disabled) {
      installAppleRowHighlight(row)
      row.setOnClickListener {
        when {
          dismissing -> Unit
          item.children.isNotEmpty() -> push(buildLevel(item.children, item.title, submenu = true), animate = true)
          item.keepsOpen -> {
            checked = !checked
            paint()
            onSelect(item.id)
          }
          else -> select(item)
        }
      }
    }
    return row
  }

  private fun backRow(label: String): View {
    val row = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = dp(44f)
      setPadding(dp(12f), dp(8f), dp(14f), dp(8f))
      contentDescription = label
      setOnClickListener { if (!dismissing) pop() }
    }
    installAppleRowHighlight(row)
    row.addView(
      ImageView(context).apply {
        setImageDrawable(drawable("ic_pierre_chevron_flat"))
        rotation = 180f
        imageTintList = ColorStateList.valueOf(style.muted)
      },
      iconParams(18f, start = 0f, end = 6f),
    )
    row.addView(
      text(label, 15.5f, style.foreground, medium = true).apply {
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
      },
      LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
    )
    return row
  }

  @SuppressLint("ClickableViewAccessibility")
  private fun installAppleRowHighlight(target: View) {
    val pressedColor = if (style.dark) 0x1EFFFFFF else 0x12000000
    target.setOnTouchListener { v, event ->
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> v.setBackgroundColor(pressedColor)
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> v.setBackgroundColor(Color.TRANSPARENT)
      }
      false
    }
  }

  private fun iconParams(glyph: Float, start: Float, end: Float): LinearLayout.LayoutParams {
    val pad = glyph * ICON_PAD / 24f
    return LinearLayout.LayoutParams(dp(glyph + 2 * pad), dp(glyph + 2 * pad)).apply {
      marginStart = dp(start - pad)
      marginEnd = dp(end - pad)
    }
  }

  private fun heading(label: String): View =
    text(label, 12f, style.muted, medium = true).apply {
      maxLines = 2
      ellipsize = TextUtils.TruncateAt.END
      setPadding(dp(14f), dp(9f), dp(14f), dp(7f))
    }

  private fun hairline(): View =
    View(context).apply {
      setBackgroundColor(if (style.dark) 0x24FFFFFF else 0x1A000000)
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        maxOf(1, (0.5f * density).roundToInt()),
      )
    }

  private fun sectionBand(): View =
    View(context).apply {
      setBackgroundColor(if (style.dark) 0x33000000 else 0x10000000)
      layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(6f))
    }

  private fun text(value: String, size: Float, color: Int, medium: Boolean): TextView =
    TextView(context).apply {
      text = value
      setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
      setTextColor(color)
      typeface = style.typeface(context, medium)
      includeFontPadding = false
    }

  private fun drawable(name: String): Drawable? {
    val id = context.resources.getIdentifier(name, "drawable", context.packageName)
    if (id == 0) return null
    return context.resources.getDrawable(id, context.theme)?.mutate()
  }

  companion object {
    private val SPRING_OPEN = OvershootInterpolator(0.75f)
    private val APPLE_EASE = PathInterpolator(0.32f, 0.72f, 0f, 1f)
    private const val ICON_PAD = 3f

    /** Opens [sections] under [anchor], above it, or over it when neither side has the room. */
    fun show(
      anchor: View,
      sections: List<T3MenuSection>,
      title: String? = null,
      gravity: Int = Gravity.START,
      contextMenu: Boolean = false,
      onDismiss: (() -> Unit)? = null,
      onSelect: (String) -> Unit,
    ): T3Menu? {
      if (sections.all { it.items.isEmpty() } || anchor.windowToken == null) return null
      val menu = T3Menu(anchor, title?.takeIf { it.isNotEmpty() }, gravity, contextMenu, onSelect, onDismiss)
      menu.show(sections)
      return menu
    }

    fun <T> sectioned(
      rows: List<T>,
      section: (T) -> String,
      titled: Boolean,
      item: (T) -> T3MenuItem,
    ): List<T3MenuSection> {
      val order = LinkedHashMap<String, MutableList<T3MenuItem>>()
      for (row in rows) order.getOrPut(section(row)) { ArrayList() } += item(row)
      return order.map { (name, items) ->
        T3MenuSection(if (titled && order.size > 1 && name.isNotEmpty()) name else null, items)
      }
    }

    fun <T> tree(
      rows: List<T>,
      id: (T) -> String,
      parent: (T) -> String,
      item: (T, List<T3MenuSection>) -> T3MenuItem,
    ): List<T3MenuSection> {
      val byParent = rows.groupBy(parent)
      fun level(parentId: String): List<T3MenuSection> {
        val children = byParent[parentId].orEmpty().filter { id(it) != parentId }
        if (children.isEmpty()) return emptyList()
        return listOf(
          T3MenuSection(
            items = children.map { row ->
              val key = id(row)
              item(row, if (key.isEmpty()) emptyList() else level(key))
            },
          ),
        )
      }
      return level("")
    }

    fun menuIcon(systemImage: String?): String? {
      val name = systemImage?.takeIf { it.isNotEmpty() } ?: return null
      return PIERRE_SYMBOLS[name] ?: PIERRE_SYMBOLS[name.removeSuffix(".fill")]
    }
  }
}

/** Menu colors and fonts from the theme's chrome config, with the navigation palette as fallback. */
internal object T3MenuStyle {
  class Resolved(
    val dark: Boolean,
    val background: Int,
    val foreground: Int,
    val muted: Int,
    val accent: Int,
    val accentBackground: Int,
    val danger: Int,
    val border: Int,
    val pressed: Int,
    private val font: String?,
    private val fontMedium: String?,
  ) {
    fun typeface(context: Context, medium: Boolean): Typeface {
      val asset = if (medium) fontMedium ?: font else font
      asset?.let { loadFontAsset(context, it) }?.let { return it }
      return if (medium) Typeface.create("sans-serif-medium", Typeface.NORMAL) else Typeface.DEFAULT
    }
  }

  @Volatile private var configured: Resolved? = null

  fun update(json: JSONObject) {
    fun color(key: String): Int? =
      json.optString(key).takeIf { it.isNotEmpty() }?.let(HybridComposerEditorView::parseColor)
    val background = color("menuBg") ?: return
    configured = Resolved(
      dark = json.optBoolean("dark"),
      background = background,
      foreground = color("menuFg") ?: return,
      muted = color("menuMuted") ?: return,
      accent = color("menuAccent") ?: return,
      accentBackground = color("menuAccentBg") ?: return,
      danger = color("menuDanger") ?: return,
      border = color("menuBorder") ?: return,
      pressed = color("menuPressed") ?: return,
      font = json.optString("uiFont").takeIf { it.isNotEmpty() },
      fontMedium = json.optString("uiFontMedium").takeIf { it.isNotEmpty() },
    )
  }

  fun resolve(context: Context): Resolved {
    configured?.let { return it }
    val palette = AndroidNavigationChrome.paletteFor(context)
    val background = liftColor(palette.screenBg, palette.headerFg, if (palette.dark) 0.08f else 0f)
    return Resolved(
      dark = palette.dark,
      background = if (palette.dark) background else Color.WHITE,
      foreground = palette.headerFg,
      muted = palette.headerMuted,
      accent = palette.actionBg,
      accentBackground = (palette.actionBg and 0x00FFFFFF) or (0x29 shl 24),
      danger = if (palette.dark) 0xFFFF453A.toInt() else 0xFFFF3B30.toInt(),
      border = palette.borderColor,
      pressed = (palette.headerFg and 0x00FFFFFF) or (0x18 shl 24),
      font = null,
      fontMedium = null,
    )
  }
}

internal fun filterMenuSections(filters: List<NavigationFilter>): List<T3MenuSection> =
  T3Menu.sectioned(filters, { it.group }, titled = true) { filter ->
    T3MenuItem(
      id = filter.id,
      title = filter.title,
      subtitle = filter.subtitle,
      systemImage = filter.systemImage,
      destructive = filter.destructive == true,
      disabled = filter.disabled == true,
      checked = filter.on,
      keepsOpen = filter.keepsMenuOpen == true,
    )
  }

internal fun contextMenuSections(entries: List<MenuItem>): List<T3MenuSection> =
  T3Menu.tree(entries, { it.id }, { it.parent }) { entry, children ->
    T3MenuItem(
      id = entry.id,
      title = entry.title,
      subtitle = entry.subtitle,
      systemImage = entry.systemImage,
      destructive = entry.destructive,
      disabled = entry.disabled,
      checked = entry.on,
      keepsOpen = entry.keepsMenuOpen == true,
      children = children,
    )
  }

/**
 * Apple iOS press & open highlight for an invisible menu trigger laid over a view drawn in JS:
 * uniform shaped state overlay matching the parent's (or its visual child's) exact bounds and
 * corner radii across solid backgrounds, gradients, maskedCorners, pills, circles, and bare icons.
 */
internal class MenuTriggerFeedback(private val view: View) {
  private val palette get() = AndroidNavigationChrome.paletteFor(view.context)
  private val stateLayer = PressHighlightDrawable()
  private val shapeRect = RectF()
  private val shapeRadii = FloatArray(8)
  private var fadeAnim: ValueAnimator? = null
  val drawable: Drawable get() = stateLayer

  var open = false
    set(value) {
      field = value
      paint(pressed = false)
    }

  init {
    view.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
      syncShape()
    }
    paint(pressed = false)
  }

  fun setPressedVisual(pressed: Boolean) {
    paint(pressed)
  }

  private fun syncShape() {
    val host = view.parent as? View ?: view
    PressShape.resolve(host, shapeRect, shapeRadii, excludeChild = if (host === view) null else view)
    if (host !== view) {
      shapeRect.offset(-view.left.toFloat(), -view.top.toFloat())
    }
    stateLayer.setShape(
      shapeRect.left,
      shapeRect.top,
      shapeRect.right,
      shapeRect.bottom,
      shapeRadii,
      view.width,
      view.height,
    )
  }

  private fun overlay(alpha: Int): Int = (palette.headerFg and 0x00FFFFFF) or (alpha shl 24)

  private fun paint(pressed: Boolean) {
    fadeAnim?.cancel()
    val targetAlpha = when {
      open -> 0x1A
      pressed -> 0x16
      else -> 0x00
    }
    if (pressed || open) {
      syncShape()
      stateLayer.setHighlightColor(overlay(targetAlpha))
      stateLayer.setHighlightAlpha(1f)
      view.invalidate()
    } else {
      val start = stateLayer.currentAlphaFraction
      if (start <= 0.001f) {
        stateLayer.setHighlightAlpha(0f)
      } else {
        fadeAnim = ValueAnimator.ofFloat(start, 0f).apply {
          duration = 160L
          interpolator = DecelerateInterpolator()
          addUpdateListener {
            stateLayer.setHighlightAlpha(it.animatedValue as Float)
            view.invalidate()
          }
          start()
        }
      }
    }
  }
}
