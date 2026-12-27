package com.margelo.nitro.app.t3reviewdiff

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.text.TextPaint
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

internal class ReviewDiffCanvasDrawing(context: Context) {
  private val density = context.resources.displayMetrics.density
  var theme: DiffTheme = DiffTheme.fallback("light")

  val backgroundPaint = Paint()
  val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG)
  val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    hinting = Paint.HINTING_ON
    isSubpixelText = false
    clearShadowLayer()
  }
  val uiPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    hinting = Paint.HINTING_ON
    isSubpixelText = false
    clearShadowLayer()
  }

  private var typefaces = ReviewDiffTypefaces("monospace", "sans-serif", "sans-serif")

  init {
    textPaint.typeface = typefaces.regular
    uiPaint.typeface = typefaces.uiBold
  }

  fun applyFonts(style: DiffStyle) {
    if (typefaces.matches(style)) return
    typefaces = ReviewDiffTypefaces(
      style.codeFontFamily,
      style.uiFontFamily,
      style.uiBoldFontFamily,
    )
    textPaint.typeface = typefaces.regular
  }

  fun fileHeaderChevronRect(top: Int, bottom: Int, style: DiffStyle): RectF {
    val centerY = (top + bottom) / 2f
    val left = style.fileHeaderHorizontalPaddingPx
    return RectF(left, centerY - 8f * density, left + 16f * density, centerY + 8f * density)
  }

  fun fileHeaderIconRect(top: Int, bottom: Int, style: DiffStyle): RectF {
    val chevron = fileHeaderChevronRect(top, bottom, style)
    val centerY = (top + bottom) / 2f
    return RectF(
      chevron.right + 6f * density,
      centerY - 9f * density,
      chevron.right + 24f * density,
      centerY + 9f * density,
    )
  }

  fun fileHeaderCheckboxRect(top: Int, bottom: Int, width: Int, style: DiffStyle): RectF {
    val centerY = (top + bottom) / 2f
    val right = width - style.fileHeaderHorizontalPaddingPx
    return RectF(
      right - 18f * density,
      centerY - 9f * density,
      right,
      centerY + 9f * density,
    )
  }

  fun fileHeaderCheckboxHitRect(top: Int, bottom: Int, width: Int, style: DiffStyle): RectF {
    val checkbox = fileHeaderCheckboxRect(top, bottom, width, style)
    return RectF(checkbox.left - 14f * density, top.toFloat(), width.toFloat(), bottom.toFloat())
  }

  fun drawDisclosureChevron(
    canvas: Canvas,
    rect: RectF,
    color: Int,
    collapsed: Boolean,
  ) {
    borderPaint.style = Paint.Style.STROKE
    borderPaint.color = withAlpha(color, 204)
    borderPaint.strokeWidth = 1.6f * density
    borderPaint.strokeCap = Paint.Cap.ROUND
    borderPaint.strokeJoin = Paint.Join.ROUND
    val path = Path()
    if (collapsed) {
      path.moveTo(rect.left + rect.width() * 0.36f, rect.top + rect.height() * 0.26f)
      path.lineTo(rect.left + rect.width() * 0.64f, rect.centerY())
      path.lineTo(rect.left + rect.width() * 0.36f, rect.bottom - rect.height() * 0.26f)
    } else {
      path.moveTo(rect.left + rect.width() * 0.24f, rect.top + rect.height() * 0.38f)
      path.lineTo(rect.centerX(), rect.top + rect.height() * 0.64f)
      path.lineTo(rect.right - rect.width() * 0.24f, rect.top + rect.height() * 0.38f)
    }
    canvas.drawPath(path, borderPaint)
    borderPaint.style = Paint.Style.FILL
  }

  fun drawFileIcon(canvas: Canvas, rect: RectF, changeType: String) {
    val (color, label) = when (changeType) {
      "new" -> theme.addText to "A"
      "deleted" -> theme.deleteText to "D"
      "rename-pure", "rename-changed", "renamed" -> theme.hunkText to "R"
      else -> theme.hunkText to "M"
    }
    val radius = 5f * density
    backgroundPaint.color = withAlpha(color, 34)
    canvas.drawRoundRect(rect, radius, radius, backgroundPaint)

    borderPaint.style = Paint.Style.STROKE
    borderPaint.color = withAlpha(color, 84)
    borderPaint.strokeWidth = 1f * density
    canvas.drawRoundRect(rect, radius, radius, borderPaint)
    borderPaint.style = Paint.Style.FILL

    configureUiPaint(uiPaint, color, 10.5f * density, "bold")
    uiPaint.textAlign = Paint.Align.CENTER
    val metrics = uiPaint.fontMetrics
    val baseline = rect.centerY() - (metrics.ascent + metrics.descent) / 2f
    canvas.drawText(label, rect.centerX(), baseline, uiPaint)
    uiPaint.textAlign = Paint.Align.LEFT
  }

  fun drawViewedCheckbox(canvas: Canvas, rect: RectF, checked: Boolean) {
    val radius = 5f * density
    if (checked) {
      backgroundPaint.color = theme.hunkText
      canvas.drawRoundRect(rect, radius, radius, backgroundPaint)
      borderPaint.style = Paint.Style.STROKE
      borderPaint.color = theme.background
      borderPaint.strokeWidth = 1.8f * density
      borderPaint.strokeCap = Paint.Cap.ROUND
      borderPaint.strokeJoin = Paint.Join.ROUND
      val path = Path().apply {
        moveTo(rect.left + rect.width() * 0.26f, rect.centerY() + rect.height() * 0.02f)
        lineTo(rect.left + rect.width() * 0.43f, rect.bottom - rect.height() * 0.28f)
        lineTo(rect.right - rect.width() * 0.24f, rect.top + rect.height() * 0.3f)
      }
      canvas.drawPath(path, borderPaint)
    } else {
      backgroundPaint.color = withAlpha(theme.background, 215)
      canvas.drawRoundRect(rect, radius, radius, backgroundPaint)
      borderPaint.style = Paint.Style.STROKE
      borderPaint.color = withAlpha(theme.mutedText, 120)
      borderPaint.strokeWidth = 1.3f * density
      canvas.drawRoundRect(rect, radius, radius, borderPaint)
    }
    borderPaint.style = Paint.Style.FILL
  }

  fun drawStickyHeaderShadow(canvas: Canvas, bottom: Float, width: Float) {
    val shadowHeight = 6f * density
    backgroundPaint.shader = LinearGradient(
      0f,
      bottom,
      0f,
      bottom + shadowHeight,
      Color.argb(26, 0, 0, 0),
      Color.TRANSPARENT,
      Shader.TileMode.CLAMP,
    )
    canvas.drawRect(0f, bottom, width, bottom + shadowHeight, backgroundPaint)
    backgroundPaint.shader = null
  }

  fun drawNoticeIcon(canvas: Canvas, rect: RectF, color: Int) {
    borderPaint.style = Paint.Style.STROKE
    borderPaint.color = color
    borderPaint.strokeWidth = 1.7f * density
    borderPaint.strokeCap = Paint.Cap.ROUND
    canvas.drawOval(rect, borderPaint)
    canvas.drawLine(
      rect.centerX(),
      rect.top + rect.height() * 0.3f,
      rect.centerX(),
      rect.top + rect.height() * 0.58f,
      borderPaint,
    )
    borderPaint.style = Paint.Style.FILL
    canvas.drawCircle(rect.centerX(), rect.bottom - rect.height() * 0.24f, density, borderPaint)
  }

  fun configureUiPaint(paint: Paint, color: Int, size: Float, weight: String) {
    paint.typeface = if (isBoldFontWeight(weight)) typefaces.uiBold else typefaces.ui
    configureTextPaint(paint, color, size)
  }

  fun configureMonospacePaint(color: Int, size: Float, weight: String) {
    textPaint.typeface = typefaces.forWeight(weight)
    configureTextPaint(textPaint, color, size)
  }

  fun configureCodePaint(color: Int, fontStyle: Int, style: DiffStyle) {
    val tokenBold = fontStyle and 2 != 0
    val italic = fontStyle and 1 != 0
    applyFonts(style)
    textPaint.typeface = when {
      tokenBold && italic -> typefaces.boldItalic
      tokenBold -> typefaces.bold
      italic -> typefaces.italic
      else -> typefaces.forWeight(style.codeFontWeight)
    }
    configureTextPaint(textPaint, color, style.codeFontSizePx)
    textPaint.isUnderlineText = fontStyle and 4 != 0
  }

  var codeLayouts = CodeLayoutCache()

  fun prepareRows(
    tokens: Map<String, List<DiffToken>>,
    style: DiffStyle,
    width: Int,
    isCancelled: () -> Boolean = { false },
  ): (List<DiffRow>) -> CodeLayoutCache {
    val stylePaints = codePaints(style)
    val paint = stylePaints[0]
    val colors = theme
    val cache = codeLayouts.copyForPreparation()
    val availableWidth = (
      width - style.changeBarWidthPx - style.gutterWidthPx -
        style.codePaddingPx * 2f
      ).toInt()
    return { rows ->
      cache.apply {
        layout(rows, tokens, paint, style, colors, availableWidth, stylePaints, isCancelled)
      }
    }
  }

  fun codeWrapLayout(
    rows: List<DiffRow>,
    tokens: Map<String, List<DiffToken>>,
    style: DiffStyle,
    width: Int,
  ): CodeWrapLayout {
    val stylePaints = codePaints(style)
    val availableWidth = width - style.changeBarWidthPx - style.gutterWidthPx -
      style.codePaddingPx * 2f
    return codeLayouts.layout(
      rows,
      tokens,
      stylePaints[0],
      style,
      theme,
      availableWidth.toInt(),
      stylePaints,
    )
  }

  /** The paints drawCode uses, indexed by a token's bold and italic bits. */
  private fun codePaints(style: DiffStyle): List<Paint> = List(4) {
    configureCodePaint(theme.text, it, style)
    TextPaint(textPaint)
  }

  private data class WidthEntry(val row: DiffRow, val tokens: List<DiffToken>?, val width: Float)
  private var widthEntries = emptyMap<String, WidthEntry>()
  private var widthRows: List<DiffRow>? = null
  private var widthTokens: Map<String, List<DiffToken>>? = null
  private var widthStyle: DiffStyle? = null
  private var measuredContentWidth = 0
  private var asciiCharacterWidth = 0f
  private var asciiFixedPitch = false
  private var wordDiffLefts = FloatArray(0)

  fun tokensChangeWidth(
    previous: Map<String, List<DiffToken>>,
    next: Map<String, List<DiffToken>>,
    style: DiffStyle,
  ): Boolean {
    if (widthStyle != style) return true
    fun changed(id: String): Boolean {
      val before = previous[id]
      val after = next[id]
      if (before == after) return false
      return if (widthEntries.containsKey(id) ||
        before.orEmpty().any { it.fontStyle and 3 != 0 } ||
        after.orEmpty().any { it.fontStyle and 3 != 0 }
      ) {
        before?.size != after?.size || before.orEmpty().indices.any { index ->
          val old = before.orEmpty()[index]
          val new = after.orEmpty()[index]
          old.content != new.content || old.fontStyle and 3 != new.fontStyle and 3
        }
      } else {
        before != null && after != null &&
          before.sumOf { it.content.length } != after.sumOf { it.content.length }
      }
    }
    val changed = next.keys.any(::changed) || previous.keys.any { it !in next && changed(it) }
    if (!changed) widthTokens = next
    return changed
  }

  fun contentWidth(
    rows: List<DiffRow>,
    tokens: Map<String, List<DiffToken>>,
    style: DiffStyle,
  ): Int {
    if (style.wordWrap) {
      widthEntries = emptyMap()
      widthRows = null
      widthTokens = null
      widthStyle = null
      return 0
    }
    if (widthRows !== rows || widthTokens !== tokens || widthStyle != style) {
      if (widthStyle != style) {
        widthEntries = emptyMap()
        configureCodePaint(theme.text, 0, style)
        asciiCharacterWidth = textPaint.measureText("M")
        asciiFixedPitch = textPaint.hasFixedPitchAscii()
      }
      val next = HashMap<String, WidthEntry>()
      var widest = 0f
      for (row in rows) {
        if (row.kind != "line" && row.kind != "hunk") continue
        val rowTokens = if (row.kind == "line") tokens[row.id] else null
        val asciiWidth = asciiRowWidth(row, rowTokens)
        val measured = if (asciiWidth >= 0f) {
          asciiWidth
        } else {
          val entry = widthEntry(row, rowTokens, style)
          next[row.id] = entry
          entry.width
        }
        widest = max(widest, measured)
      }
      widthEntries = next
      widthRows = rows
      widthTokens = tokens
      widthStyle = style
      measuredContentWidth = ceil(
        style.changeBarWidthPx + style.gutterWidthPx + style.codePaddingPx * 2f + widest,
      ).toInt()
    }
    return measuredContentWidth
  }

  private fun widthEntry(row: DiffRow, tokens: List<DiffToken>?, style: DiffStyle): WidthEntry {
    val cached = widthEntries[row.id]
    return if (cached?.row == row && cached.tokens == tokens) {
      cached
    } else {
      WidthEntry(row, tokens, measureRowWidth(row, tokens, style))
    }
  }

  private fun asciiRowWidth(row: DiffRow, tokens: List<DiffToken>?): Float {
    val fixedPitch = asciiFixedPitch && row.kind == "line" && row.isPlainAscii
    if (!fixedPitch || tokens.orEmpty().any { it.fontStyle and 3 != 0 }) {
      return -1f
    }
    val length = if (tokens.isNullOrEmpty()) {
      row.content.length
    } else {
      tokens.sumOf { it.content.length }
    }
    return length * asciiCharacterWidth
  }

  private fun measureRowWidth(row: DiffRow, tokens: List<DiffToken>?, style: DiffStyle): Float {
    if (row.kind == "hunk") {
      configureMonospacePaint(theme.hunkText, style.hunkFontSizePx, style.hunkFontWeight)
      return textPaint.measureText(row.text.ifEmpty { row.content })
    }
    val lines = CodeWrapLayout.NONE.lines(row)
    return forEachCodePiece(row, tokens, style, lines) { text, start, end, _, _, _, _ ->
      textPaint.measureText(text, start, end)
    }
  }

  private inline fun forEachCodePiece(
    row: DiffRow,
    tokens: List<DiffToken>?,
    style: DiffStyle,
    lines: CodeLines,
    piece: (
      text: String,
      start: Int,
      end: Int,
      tokenStart: Int,
      x: Float,
      line: Int,
      note: Boolean,
    ) -> Float,
  ): Float {
    val noteStart = row.noteStart ?: Int.MAX_VALUE
    var line = 0
    var x = 0f
    var tokenStart = 0
    val runCount = if (tokens.isNullOrEmpty()) 1 else tokens.size
    for (index in 0 until runCount) {
      val run = tokens?.getOrNull(index)
      val text = run?.content ?: row.content
      var start = 0
      while (start < text.length) {
        while (line + 1 < lines.starts.size && lines.starts[line + 1] <= tokenStart + start) {
          line += 1
          x = 0f
        }
        val note = tokenStart + start >= noteStart
        var end = min(text.length, lines.end(line, Int.MAX_VALUE) - tokenStart)
        if (!note) end = min(end, noteStart - tokenStart)
        if (start == 0 || tokenStart + start == noteStart) {
          configureCodePaint(
            if (note) theme.warningText else run?.color ?: theme.text,
            run?.fontStyle ?: 0,
            style,
          )
        }
        x += piece(text, start, end, tokenStart, x, line, note)
        start = end
      }
      tokenStart += text.length
    }
    return x
  }

  fun lineNumberColor(change: String): Int = when (change) {
    "add" -> theme.addText
    "delete" -> theme.deleteText
    else -> withAlpha(theme.mutedText, 185)
  }

  fun drawDeleteStripes(
    canvas: Canvas,
    top: Int,
    bottom: Int,
    width: Float,
    color: Int,
  ) {
    backgroundPaint.color = color
    var y = top.toFloat()
    while (y < bottom) {
      canvas.drawRect(0f, y, width, min(bottom.toFloat(), y + density), backgroundPaint)
      y += 2f * density
    }
  }

  fun drawWordDiffRanges(
    canvas: Canvas,
    row: DiffRow,
    tokens: List<DiffToken>?,
    codeX: Float,
    top: Int,
    bottom: Int,
    lines: CodeLines,
    style: DiffStyle,
  ) {
    val changed = row.change == "add" || row.change == "delete"
    if (lines.nativeLayout != null || row.wordDiffRanges.isEmpty() || !changed) return
    val color = if (row.change == "add") theme.addBar else theme.deleteBar
    backgroundPaint.color = withAlpha(color, 71)
    configureCodePaint(theme.text, 0, style)
    val fontHeight = textPaint.fontMetrics.run { descent - ascent }
    val highlightHeight = max(4f * density, min(bottom - top - 4f * density, fontHeight))
    val highlightTop = (top + bottom - highlightHeight) / 2f
    if (wordDiffLefts.size < row.wordDiffRanges.size) {
      wordDiffLefts = FloatArray(row.wordDiffRanges.size)
    }
    val lefts = wordDiffLefts
    val lastEnd = row.wordDiffRanges.maxOf { it.end }
    forEachCodePiece(row, tokens, style, lines) { text, start, end, tokenStart, x, line, _ ->
      val pieceX = codeX + x
      val advance = textPaint.measureText(text, start, end)

      fun edge(at: Int) = if (at == end) {
        pieceX + advance
      } else {
        pieceX + textPaint.getRunAdvance(text, start, end, start, end, false, at)
      }
      row.wordDiffRanges.forEachIndexed { index, range ->
        val left = max(range.start, lines.starts[line]) - tokenStart
        val right = min(range.end, lines.end(line, Int.MAX_VALUE)) - tokenStart
        if (right <= left) return@forEachIndexed
        if (left in start until end) lefts[index] = edge(left)
        if (right in start + 1..end) {
          val lineTop = highlightTop + line * lines.height
          val rightX = max(lefts[index] + 2f * density, edge(right))
          canvas.drawRoundRect(
            RectF(lefts[index], lineTop, rightX, lineTop + highlightHeight),
            3f * density,
            3f * density,
            backgroundPaint,
          )
        }
      }
      if (tokenStart + end >= lastEnd) return
      advance
    }
  }

  fun drawCode(
    canvas: Canvas,
    row: DiffRow,
    tokens: List<DiffToken>?,
    codeX: Float,
    baseline: Float,
    style: DiffStyle,
    lines: CodeLines,
  ) {
    val nativeLayout = lines.nativeLayout
    if (nativeLayout != null) {
      canvas.save()
      canvas.translate(codeX, baseline - nativeLayout.getLineBaseline(0))
      nativeLayout.draw(canvas)
      canvas.restore()
      return
    }
    forEachCodePiece(row, tokens, style, lines) { text, start, end, _, x, line, note ->
      val lineBaseline = baseline + line * lines.height
      if (lineBaseline + textPaint.fontMetrics.descent >= canvas.clipBounds.top &&
        lineBaseline + textPaint.fontMetrics.ascent <= canvas.clipBounds.bottom
      ) {
        val left = codeX + x
        val segmentWidth = textPaint.measureText(text, start, end)
        fillNote(canvas, note, left, left + segmentWidth, lineBaseline)
        canvas.drawText(text, start, end, left, lineBaseline, textPaint)
        segmentWidth
      } else {
        0f
      }
    }
  }

  fun noticeColor(row: DiffRow): Int =
    if (row.tone == "warning") theme.warningText else theme.mutedText

  fun noticeFill(row: DiffRow): Int =
    if (row.tone == "warning") theme.warningBackground else theme.background

  private fun fillNote(canvas: Canvas, note: Boolean, left: Float, right: Float, baseline: Float) {
    if (!note) return
    backgroundPaint.color = theme.warningBackground
    val metrics = textPaint.fontMetrics
    val top = baseline + metrics.ascent
    canvas.drawRect(left, top, right, baseline + metrics.descent, backgroundPaint)
  }

  fun drawFileHeaderPathScrollFades(
    canvas: Canvas,
    pathRect: RectF,
    horizontalOffset: Int,
    maxOffset: Int,
  ) {
    if (maxOffset <= 0 || pathRect.width() <= 0f) return
    val fadeWidth = min(28f * density, pathRect.width() / 3f)
    if (horizontalOffset > 0) {
      drawHorizontalFade(
        canvas,
        RectF(pathRect.left, pathRect.top, pathRect.left + fadeWidth, pathRect.bottom),
        fadesToRight = false,
      )
    }
    if (horizontalOffset < maxOffset) {
      drawHorizontalFade(
        canvas,
        RectF(pathRect.right - fadeWidth, pathRect.top, pathRect.right, pathRect.bottom),
        fadesToRight = true,
      )
    }
  }

  private fun configureTextPaint(paint: Paint, color: Int, size: Float) {
    paint.textSize = size
    paint.color = color
    paint.style = Paint.Style.FILL
    paint.textAlign = Paint.Align.LEFT
    paint.isUnderlineText = false
    paint.isFakeBoldText = false
    paint.clearShadowLayer()
  }

  private fun drawHorizontalFade(canvas: Canvas, rect: RectF, fadesToRight: Boolean) {
    val opaque = theme.headerBackground
    val transparent = Color.argb(0, Color.red(opaque), Color.green(opaque), Color.blue(opaque))
    backgroundPaint.shader = LinearGradient(
      rect.left,
      rect.centerY(),
      rect.right,
      rect.centerY(),
      if (fadesToRight) transparent else opaque,
      if (fadesToRight) opaque else transparent,
      Shader.TileMode.CLAMP,
    )
    canvas.drawRect(rect, backgroundPaint)
    backgroundPaint.shader = null
  }

  private fun isBoldFontWeight(weight: String): Boolean = when (weight.lowercase()) {
    "medium", "semibold", "semi-bold", "bold", "heavy", "black" -> true
    else -> false
  }

  private fun withAlpha(color: Int, alpha: Int): Int =
    Color.argb(alpha, Color.red(color), Color.green(color), Color.blue(color))
}

private class ReviewDiffTypefaces(
  private val codeFamily: String,
  private val uiFamily: String,
  private val uiBoldFamily: String,
) {
  private val resolvedCode = resolveFamily(codeFamily, Typeface.MONOSPACE)
  private val resolvedUi = resolveFamily(uiFamily, Typeface.SANS_SERIF)
  private val resolvedUiBold = resolveFamily(uiBoldFamily, Typeface.SANS_SERIF)

  val regular: Typeface = Typeface.create(resolvedCode, Typeface.NORMAL)
  private val medium: Typeface =
    if (resolvedCode == Typeface.MONOSPACE) Typeface.create("monospace-medium", Typeface.NORMAL)
    else regular
  val bold: Typeface = Typeface.create(resolvedCode, Typeface.BOLD)
  val italic: Typeface = Typeface.create(resolvedCode, Typeface.ITALIC)
  val boldItalic: Typeface = Typeface.create(resolvedCode, Typeface.BOLD_ITALIC)
  val ui: Typeface = Typeface.create(resolvedUi, Typeface.NORMAL)
  val uiBold: Typeface = Typeface.create(resolvedUiBold, Typeface.BOLD)

  fun matches(style: DiffStyle): Boolean =
    style.codeFontFamily == codeFamily &&
      style.uiFontFamily == uiFamily &&
      style.uiBoldFontFamily == uiBoldFamily

  fun forWeight(weight: String): Typeface = when (weight.lowercase()) {
    "medium", "semibold", "semi-bold" -> medium
    "bold", "heavy", "black" -> bold
    else -> regular
  }

  companion object {
    private fun resolveFamily(name: String, fallback: Typeface): Typeface {
      val trimmed = name.trim().lowercase()
      return when {
        trimmed.isEmpty() || trimmed == "system" || trimmed == "sans-serif" -> fallback
        trimmed == "monospace" || trimmed == "ui-monospace" || trimmed == "menlo" || trimmed == "courier" ->
          Typeface.MONOSPACE
        else -> Typeface.create(name, Typeface.NORMAL)
      }
    }
  }
}
