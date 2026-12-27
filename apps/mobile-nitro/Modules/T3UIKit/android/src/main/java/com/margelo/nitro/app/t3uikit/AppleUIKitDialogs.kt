package com.margelo.nitro.app.t3uikit

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.app.Dialog
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.InputType
import android.text.TextUtils
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.Window
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import android.view.animation.OvershootInterpolator
import android.view.animation.PathInterpolator
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.NumberPicker
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.fragment.app.FragmentActivity
import com.google.android.material.bottomsheet.BottomSheetBehavior
import com.google.android.material.bottomsheet.BottomSheetDialog
import com.margelo.nitro.navigation.AndroidNavigationChrome
import com.margelo.nitro.navigation.LiquidGlassSurface
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt

private fun Context.dpPx(value: Float): Int = (value * resources.displayMetrics.density).roundToInt()

private val APPLE_SPRING_EASE = PathInterpolator(0.32f, 0.72f, 0f, 1f)
private val APPLE_ALERT_POP = OvershootInterpolator(0.65f)

internal data class AppleDialogButton(
  val title: String,
  val style: String, // "default" | "cancel" | "destructive"
  val onClick: () -> Unit,
)

internal data class AppleDialogField(
  val label: String,
  val placeholder: String,
  val initialValue: String = "",
  val secure: Boolean = false,
)

/**
 * Apple iOS 26 UIAlertController (Alert style):
 * frosted Liquid Glass centered card (26dp radius), centered SemiBold title & body,
 * clean rounded iOS inputs (no Material TextInputLayout boxes), and capsule action buttons.
 */
internal object AppleAlertDialog {
  fun show(
    activity: FragmentActivity,
    title: String,
    message: String,
    fields: List<AppleDialogField> = emptyList(),
    buttons: List<AppleDialogButton>,
    requireAllFieldsFilled: Boolean = false,
    onDismiss: () -> Unit,
  ): Dialog {
    val style = T3MenuStyle.resolve(activity)
    val density = activity.resources.displayMetrics.density
    val dialog = Dialog(activity)
    dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
    dialog.setCanceledOnTouchOutside(false)

    val cardRadius = 26f * density
    val card = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      background = LiquidGlassSurface.GlassDrawable(
        dark = style.dark,
        density = density,
        cornerRadiusPx = cardRadius,
        elevated = true,
      )
      elevation = 18f * density
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        val shadow = if (style.dark) 0xAA000000.toInt() else 0x3D000000
        outlineAmbientShadowColor = shadow
        outlineSpotShadowColor = shadow
      }
      setPadding(activity.dpPx(20f), activity.dpPx(22f), activity.dpPx(20f), activity.dpPx(18f))
    }

    if (title.isNotEmpty()) {
      card.addView(
        TextView(activity).apply {
          text = title
          setTextColor(style.foreground)
          setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
          typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
          letterSpacing = -0.015f
          gravity = Gravity.CENTER_HORIZONTAL
        },
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
      )
    }

    if (message.isNotEmpty()) {
      card.addView(
        TextView(activity).apply {
          text = message
          setTextColor(style.muted)
          setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
          setLineSpacing(2f * density, 1f)
          gravity = Gravity.CENTER_HORIZONTAL
        },
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
          topMargin = if (title.isNotEmpty()) activity.dpPx(6f) else 0
        },
      )
    }

    val inputs = ArrayList<EditText>()
    if (fields.isNotEmpty()) {
      val fieldColumn = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
      }
      fields.forEachIndexed { idx, spec ->
        val wrapper = FrameLayout(activity).apply {
          background = GradientDrawable().apply {
            cornerRadius = 12f * density
            setColor(if (style.dark) 0x26FFFFFF else 0x0F000000)
            setStroke(max(1, (0.5f * density).roundToInt()), if (style.dark) 0x22FFFFFF else 0x16000000)
          }
        }
        val edit = EditText(activity).apply {
          background = null
          hint = spec.placeholder.ifEmpty { spec.label }
          setText(spec.initialValue)
          setSelection(spec.initialValue.length)
          setTextColor(style.foreground)
          setHintTextColor(style.muted)
          setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
          isSingleLine = true
          contentDescription = spec.label.ifEmpty { spec.placeholder }
          inputType = if (spec.secure) {
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
          } else {
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
          }
          setPadding(
            activity.dpPx(12f),
            activity.dpPx(10f),
            activity.dpPx(if (spec.secure) 38f else 12f),
            activity.dpPx(10f),
          )
        }
        wrapper.addView(
          edit,
          FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
        )
        if (spec.secure) {
          var visible = false
          val eye = ImageView(activity).apply {
            val iconRes = activity.resources.getIdentifier("ic_pierre_eye", "drawable", activity.packageName)
            if (iconRes != 0) setImageResource(iconRes)
            setColorFilter(style.muted)
            scaleType = ImageView.ScaleType.CENTER_INSIDE
            setPadding(activity.dpPx(8f), activity.dpPx(8f), activity.dpPx(8f), activity.dpPx(8f))
            setOnClickListener {
              visible = !visible
              val sel = edit.selectionEnd
              edit.inputType = if (visible) {
                InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
              } else {
                InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
              }
              edit.setSelection(sel.coerceIn(0, edit.text?.length ?: 0))
            }
          }
          wrapper.addView(
            eye,
            FrameLayout.LayoutParams(activity.dpPx(34f), activity.dpPx(34f), Gravity.CENTER_VERTICAL or Gravity.END).apply {
              marginEnd = activity.dpPx(2f)
            },
          )
        }
        inputs += edit
        fieldColumn.addView(
          wrapper,
          LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            if (idx > 0) topMargin = activity.dpPx(8f)
          },
        )
      }
      card.addView(
        fieldColumn,
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
          topMargin = activity.dpPx(14f)
        },
      )
    }

    val actionViews = ArrayList<Pair<AppleDialogButton, TextView>>()
    val horizontal = buttons.size == 2
    val buttonBox = LinearLayout(activity).apply {
      orientation = if (horizontal) LinearLayout.HORIZONTAL else LinearLayout.VERTICAL
    }
    buttons.forEachIndexed { idx, btn ->
      val isCancel = btn.style == "cancel"
      val isDestructive = btn.style == "destructive"
      val pillFill = when {
        isDestructive -> if (style.dark) 0x30FF453A else 0x1FFF3B30
        isCancel -> if (style.dark) 0x24FFFFFF else 0x12000000
        else -> style.accent
      }
      val textColor = when {
        isDestructive -> if (style.dark) 0xFFFF453A.toInt() else 0xFFFF3B30.toInt()
        isCancel -> style.foreground
        else -> Color.WHITE
      }
      val pillBg = GradientDrawable().apply {
        cornerRadius = activity.dpPx(22f).toFloat()
        setColor(pillFill)
      }
      val tv = TextView(activity).apply {
        text = btn.title
        setTextColor(textColor)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 15.5f)
        typeface = Typeface.create("sans-serif-medium", if (isCancel) Typeface.NORMAL else Typeface.BOLD)
        gravity = Gravity.CENTER
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        background = pillBg
        setPadding(activity.dpPx(12f), 0, activity.dpPx(12f), 0)
        setOnTouchListener { v, event ->
          when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> v.animate().scaleX(0.96f).scaleY(0.96f).alpha(0.82f).setDuration(80L).start()
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL ->
              v.animate().scaleX(1f).scaleY(1f).alpha(1f).setDuration(160L).start()
          }
          false
        }
        setOnClickListener {
          btn.onClick()
          dialog.dismiss()
        }
      }
      actionViews += btn to tv
      val lp = if (horizontal) {
        LinearLayout.LayoutParams(0, activity.dpPx(44f), 1f).apply {
          if (idx > 0) marginStart = activity.dpPx(10f)
        }
      } else {
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, activity.dpPx(44f)).apply {
          if (idx > 0) topMargin = activity.dpPx(8f)
        }
      }
      buttonBox.addView(tv, lp)
    }

    card.addView(
      buttonBox,
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
        topMargin = activity.dpPx(18f)
      },
    )

    if (requireAllFieldsFilled && inputs.isNotEmpty()) {
      fun syncEnabled() {
        val ready = inputs.all { !it.text.isNullOrEmpty() }
        for ((btn, tv) in actionViews) {
          if (btn.style != "cancel") {
            tv.isEnabled = ready
            tv.alpha = if (ready) 1f else 0.4f
          }
        }
      }
      val watcher = object : TextWatcher {
        override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
        override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
        override fun afterTextChanged(s: Editable?) = syncEnabled()
      }
      inputs.forEach { it.addTextChangedListener(watcher) }
      syncEnabled()
    }

    val container = FrameLayout(activity).apply {
      setPadding(activity.dpPx(24f), activity.dpPx(24f), activity.dpPx(24f), activity.dpPx(24f))
      addView(
        card,
        FrameLayout.LayoutParams(activity.dpPx(296f), ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER),
      )
    }
    dialog.setContentView(container)
    dialog.window?.apply {
      setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
      setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
      setDimAmount(if (style.dark) 0.56f else 0.34f)
      if (fields.isNotEmpty()) {
        setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE)
      }
    }
    dialog.setOnDismissListener { onDismiss() }
    dialog.show()

    card.alpha = 0f
    card.scaleX = 1.08f
    card.scaleY = 1.08f
    card.animate()
      .alpha(1f)
      .scaleX(1f)
      .scaleY(1f)
      .setDuration(220L)
      .setInterpolator(APPLE_ALERT_POP)
      .start()

    inputs.firstOrNull()?.requestFocus()
    return dialog
  }

  fun readFieldValues(dialog: Dialog): List<String> {
    val result = ArrayList<String>()
    fun walk(view: View) {
      if (view is EditText) result += view.text?.toString() ?: ""
      else if (view is ViewGroup) {
        for (i in 0 until view.childCount) walk(view.getChildAt(i))
      }
    }
    dialog.window?.decorView?.let(::walk)
    return result
  }

  fun clearFields(dialog: Dialog) {
    fun walk(view: View) {
      if (view is EditText) view.setText("")
      else if (view is ViewGroup) {
        for (i in 0 until view.childCount) walk(view.getChildAt(i))
      }
    }
    dialog.window?.decorView?.let(::walk)
  }
}

/**
 * Apple iOS UIAlertController (ActionSheet style):
 * bottom-anchored floating frosted glass options card + detached rounded Cancel card below.
 */
internal object AppleActionSheet {
  fun show(
    activity: FragmentActivity,
    title: String,
    options: Array<ChoiceOption>,
    cancelTitle: String,
    onChoice: (Int) -> Unit,
    onDismiss: () -> Unit,
  ): Dialog {
    val style = T3MenuStyle.resolve(activity)
    val density = activity.resources.displayMetrics.density
    val dialog = Dialog(activity, android.R.style.Theme_Translucent_NoTitleBar)
    dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
    dialog.setCanceledOnTouchOutside(true)

    val stack = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(activity.dpPx(10f), activity.dpPx(10f), activity.dpPx(10f), activity.dpPx(12f))
    }

    val cardRadius = 20f * density
    val optionsCard = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      background = LiquidGlassSurface.GlassDrawable(
        dark = style.dark,
        density = density,
        cornerRadiusPx = cardRadius,
        elevated = true,
      )
      elevation = 14f * density
      clipToOutline = true
    }

    fun hairline(): View = View(activity).apply {
      setBackgroundColor(if (style.dark) 0x22FFFFFF else 0x16000000)
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        max(1, (0.5f * density).roundToInt()),
      )
    }

    if (title.isNotEmpty()) {
      optionsCard.addView(
        TextView(activity).apply {
          text = title
          setTextColor(style.muted)
          setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
          typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
          gravity = Gravity.CENTER
          setPadding(activity.dpPx(16f), activity.dpPx(13f), activity.dpPx(16f), activity.dpPx(13f))
        },
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
      )
      optionsCard.addView(hairline())
    }

    val rowsColumn = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    val pressedBg = if (style.dark) 0x1EFFFFFF else 0x12000000
    options.forEachIndexed { index, option ->
      if (index > 0) rowsColumn.addView(hairline())
      val row = FrameLayout(activity).apply {
        minimumHeight = activity.dpPx(52f)
        setPadding(activity.dpPx(18f), activity.dpPx(12f), activity.dpPx(18f), activity.dpPx(12f))
        setOnTouchListener { v, event ->
          when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> v.setBackgroundColor(pressedBg)
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> v.setBackgroundColor(Color.TRANSPARENT)
          }
          false
        }
        setOnClickListener {
          onChoice(index)
          dialog.dismiss()
        }
      }
      val label = TextView(activity).apply {
        text = option.title
        setTextColor(if (option.selected) style.accent else style.foreground)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
        typeface = Typeface.create("sans-serif-medium", if (option.selected) Typeface.BOLD else Typeface.NORMAL)
        gravity = Gravity.CENTER
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
      }
      row.addView(
        label,
        FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER).apply {
          marginStart = activity.dpPx(24f)
          marginEnd = activity.dpPx(24f)
        },
      )
      if (option.selected) {
        val checkId = activity.resources.getIdentifier("ic_pierre_check", "drawable", activity.packageName)
        if (checkId != 0) {
          val check = ImageView(activity).apply {
            setImageResource(checkId)
            setColorFilter(style.accent)
            scaleType = ImageView.ScaleType.FIT_CENTER
          }
          row.addView(
            check,
            FrameLayout.LayoutParams(activity.dpPx(20f), activity.dpPx(20f), Gravity.CENTER_VERTICAL or Gravity.END),
          )
        }
      }
      rowsColumn.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }

    val scroll = ScrollView(activity).apply {
      isVerticalScrollBarEnabled = false
      overScrollMode = View.OVER_SCROLL_NEVER
      addView(rowsColumn)
    }
    optionsCard.addView(
      scroll,
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
    )

    val cancelCard = TextView(activity).apply {
      text = cancelTitle
      setTextColor(style.accent)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
      typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
      gravity = Gravity.CENTER
      background = LiquidGlassSurface.GlassDrawable(
        dark = style.dark,
        density = density,
        cornerRadiusPx = cardRadius,
        elevated = true,
      )
      elevation = 14f * density
      setOnTouchListener { v, event ->
        when (event.actionMasked) {
          MotionEvent.ACTION_DOWN -> v.animate().scaleX(0.98f).scaleY(0.98f).alpha(0.84f).setDuration(80L).start()
          MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL ->
            v.animate().scaleX(1f).scaleY(1f).alpha(1f).setDuration(150L).start()
        }
        false
      }
      setOnClickListener { dialog.dismiss() }
    }

    val maxListH = (activity.resources.displayMetrics.heightPixels * 0.65f).roundToInt()
    stack.addView(
      optionsCard,
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
    )
    stack.addView(
      cancelCard,
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, activity.dpPx(54f)).apply {
        topMargin = activity.dpPx(8f)
      },
    )

    val scrim = FrameLayout(activity).apply {
      setBackgroundColor(if (style.dark) 0x80000000.toInt() else 0x52000000)
      setOnClickListener { dialog.dismiss() }
      addView(
        stack,
        FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM),
      )
    }
    ViewCompat.setOnApplyWindowInsetsListener(scrim) { _, insets ->
      val nav = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom
      stack.setPadding(activity.dpPx(10f), activity.dpPx(10f), activity.dpPx(10f), nav + activity.dpPx(10f))
      insets
    }
    scroll.layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
    optionsCard.addOnLayoutChangeListener { v, _, _, _, _, _, _, _, _ ->
      if (v.height > maxListH) {
        scroll.layoutParams.height = maxListH - activity.dpPx(48f)
        scroll.requestLayout()
      }
    }

    dialog.setContentView(scrim)
    dialog.window?.apply {
      setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
      setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
      addFlags(WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN)
    }
    dialog.setOnDismissListener { onDismiss() }
    dialog.show()

    scrim.alpha = 0f
    stack.translationY = activity.dpPx(120f).toFloat()
    scrim.animate().alpha(1f).setDuration(200L).start()
    stack.animate().translationY(0f).setDuration(300L).setInterpolator(APPLE_SPRING_EASE).start()
    return dialog
  }
}

/**
 * Single-step Apple iOS Wheel Date & Time Picker Sheet replacing sequential Material Date + Clock dialogs.
 */
internal object AppleDateTimeSheet {
  fun show(
    activity: FragmentActivity,
    title: String,
    initialInstant: Instant,
    minInstant: Instant?,
    confirmBg: Int,
    confirmFg: Int,
    onResult: (String?) -> Unit,
  ): BottomSheetDialog {
    val palette = AndroidNavigationChrome.paletteFor(activity)
    val density = activity.resources.displayMetrics.density
    val zone = ZoneId.systemDefault()
    val initialZoned = initialInstant.atZone(zone)
    val startDate = (minInstant?.atZone(zone)?.toLocalDate() ?: LocalDate.now(zone)).let { minDate ->
      if (initialZoned.toLocalDate().isBefore(minDate)) initialZoned.toLocalDate() else minDate
    }
    val dayCount = 120
    val days = Array(dayCount) { offset -> startDate.plusDays(offset.toLong()) }
    val dayFormatter = DateTimeFormatter.ofPattern("EEE, MMM d", Locale.getDefault())
    val today = LocalDate.now(zone)
    val dayLabels = Array(dayCount) { i ->
      val d = days[i]
      when (d) {
        today -> "Today"
        today.plusDays(1) -> "Tomorrow"
        else -> dayFormatter.format(d)
      }
    }
    val initialDayIndex = days.indexOfFirst { it == initialZoned.toLocalDate() }.coerceAtLeast(0)

    var resolved = false
    val dialog = BottomSheetDialog(activity)
    val root = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      setBackgroundColor(palette.screenBg)
      setPadding(0, 0, 0, activity.dpPx(20f))
    }

    root.addView(
      AndroidNavigationChrome.createAppleGrabberView(activity),
      LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
    )

    val dayPicker = NumberPicker(activity).apply {
      minValue = 0
      maxValue = dayCount - 1
      displayedValues = dayLabels
      value = initialDayIndex
      wrapSelectorWheel = false
      descendantFocusability = NumberPicker.FOCUS_BLOCK_DESCENDANTS
    }
    val hourPicker = NumberPicker(activity).apply {
      minValue = 0
      maxValue = 23
      displayedValues = Array(24) { String.format(Locale.US, "%02d", it) }
      value = initialZoned.hour
      wrapSelectorWheel = true
      descendantFocusability = NumberPicker.FOCUS_BLOCK_DESCENDANTS
    }
    val minutePicker = NumberPicker(activity).apply {
      minValue = 0
      maxValue = 59
      displayedValues = Array(60) { String.format(Locale.US, "%02d", it) }
      value = initialZoned.minute
      wrapSelectorWheel = true
      descendantFocusability = NumberPicker.FOCUS_BLOCK_DESCENDANTS
    }
    for (picker in listOf(dayPicker, hourPicker, minutePicker)) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        picker.textColor = palette.headerFg
        picker.textSize = 18f * activity.resources.displayMetrics.scaledDensity
        picker.selectionDividerHeight = 0
      }
    }

    val header = FrameLayout(activity).apply {
      setPadding(activity.dpPx(16f), activity.dpPx(6f), activity.dpPx(16f), activity.dpPx(10f))
    }
    val closeBtn = ImageButton(activity).apply {
      background = LiquidGlassSurface.GlassDrawable(palette.dark, density, activity.dpPx(18f).toFloat())
      scaleType = ImageView.ScaleType.CENTER_INSIDE
      contentDescription = activity.getString(android.R.string.cancel)
      val closeRes = activity.resources.getIdentifier("ic_t3_close", "drawable", activity.packageName)
      if (closeRes != 0) {
        setImageDrawable(activity.getDrawable(closeRes)?.mutate()?.apply { setTint(palette.headerFg) })
      }
      setOnClickListener { dialog.dismiss() }
    }
    val titleView = TextView(activity).apply {
      text = title.ifEmpty { "Select date & time" }
      setTextColor(palette.headerFg)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
      typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
      letterSpacing = -0.015f
      gravity = Gravity.CENTER
    }
    val confirmBtn = ImageButton(activity).apply {
      background = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(confirmBg)
      }
      scaleType = ImageView.ScaleType.CENTER_INSIDE
      contentDescription = activity.getString(android.R.string.ok)
      val checkRes = activity.resources.getIdentifier("ic_t3_check", "drawable", activity.packageName)
      if (checkRes != 0) {
        setImageDrawable(activity.getDrawable(checkRes)?.mutate()?.apply { setTint(confirmFg) })
      }
      setOnClickListener {
        val pickedDate = days[dayPicker.value]
        val pickedZoned = ZonedDateTime.of(
          pickedDate.year,
          pickedDate.monthValue,
          pickedDate.dayOfMonth,
          hourPicker.value,
          minutePicker.value,
          0,
          0,
          zone,
        )
        var chosen = pickedZoned.toInstant()
        if (minInstant != null && chosen.isBefore(minInstant)) {
          chosen = pickedZoned.withLaterOffsetAtOverlap().toInstant()
        }
        if (minInstant != null && chosen.isBefore(minInstant)) {
          chosen = minInstant
        }
        resolved = true
        onResult(chosen.toString())
        dialog.dismiss()
      }
    }
    header.addView(closeBtn, FrameLayout.LayoutParams(activity.dpPx(36f), activity.dpPx(36f), Gravity.CENTER_VERTICAL or Gravity.START))
    header.addView(titleView, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER).apply {
      marginStart = activity.dpPx(48f)
      marginEnd = activity.dpPx(48f)
    })
    header.addView(confirmBtn, FrameLayout.LayoutParams(activity.dpPx(36f), activity.dpPx(36f), Gravity.CENTER_VERTICAL or Gravity.END))
    root.addView(header, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

    // Wheel stage with iOS translucent selection lens pill across the center row.
    val wheelStage = FrameLayout(activity).apply {
      setPadding(activity.dpPx(16f), activity.dpPx(4f), activity.dpPx(16f), activity.dpPx(8f))
    }
    val selectionBand = View(activity).apply {
      background = GradientDrawable().apply {
        cornerRadius = 12f * density
        setColor(if (palette.dark) 0x22FFFFFF else 0x10000000)
      }
    }
    wheelStage.addView(
      selectionBand,
      FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, activity.dpPx(38f), Gravity.CENTER),
    )

    val wheelRow = LinearLayout(activity).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    wheelRow.addView(dayPicker, LinearLayout.LayoutParams(0, activity.dpPx(196f), 2.2f))
    wheelRow.addView(hourPicker, LinearLayout.LayoutParams(0, activity.dpPx(196f), 1f))
    wheelRow.addView(
      TextView(activity).apply {
        text = ":"
        setTextColor(palette.headerFg)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
        typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
        gravity = Gravity.CENTER
      },
      LinearLayout.LayoutParams(activity.dpPx(12f), ViewGroup.LayoutParams.WRAP_CONTENT),
    )
    wheelRow.addView(minutePicker, LinearLayout.LayoutParams(0, activity.dpPx(196f), 1f))
    wheelStage.addView(wheelRow, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    root.addView(wheelStage, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

    dialog.setContentView(root)
    dialog.setOnShowListener {
      val sheet = dialog.findViewById<View>(com.google.android.material.R.id.design_bottom_sheet)
      if (sheet != null) {
        dialog.behavior.state = BottomSheetBehavior.STATE_EXPANDED
        dialog.behavior.skipCollapsed = true
        AndroidNavigationChrome.styleSheetSurface(sheet)
      }
    }
    dialog.setOnDismissListener {
      if (!resolved) onResult(null)
    }
    dialog.show()
    return dialog
  }
}

/**
 * Apple iOS floating Liquid Glass capsule toast replacing Material's rectangular dark Snackbar.
 */
internal class AppleFloatingToast(
  private val root: ViewGroup,
  message: String,
  actionTitle: String,
  private val onAction: () -> Unit,
  private val onDismiss: () -> Unit,
) {
  private val context = root.context
  private val density = context.resources.displayMetrics.density
  private val handler = Handler(Looper.getMainLooper())
  private val palette = AndroidNavigationChrome.paletteFor(context)
  private val style = T3MenuStyle.resolve(context)
  private val pill: LinearLayout
  private var dismissed = false
  private var dragX = 0f
  private var settleAnim: ValueAnimator? = null
  private val autoDismiss = Runnable { dismiss() }

  init {
    val radius = 24f * density
    pill = LinearLayout(context).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      background = LiquidGlassSurface.GlassDrawable(
        dark = palette.dark,
        density = density,
        cornerRadiusPx = radius,
        elevated = true,
      )
      elevation = 12f * density
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        val shadow = if (palette.dark) 0x99000000.toInt() else 0x32000000
        outlineAmbientShadowColor = shadow
        outlineSpotShadowColor = shadow
      }
      setPadding(context.dpPx(18f), context.dpPx(12f), context.dpPx(if (actionTitle.isNotEmpty()) 10f else 18f), context.dpPx(12f))
    }

    val textView = TextView(context).apply {
      text = message
      setTextColor(palette.headerFg)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
      typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
      maxLines = 2
      ellipsize = TextUtils.TruncateAt.END
    }
    pill.addView(
      textView,
      LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
    )

    if (actionTitle.isNotEmpty()) {
      val actionBtn = TextView(context).apply {
        text = actionTitle
        setTextColor(style.accent)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
        typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
        setPadding(context.dpPx(12f), context.dpPx(4f), context.dpPx(10f), context.dpPx(4f))
        setOnClickListener {
          dismiss()
          onAction()
        }
      }
      pill.addView(
        actionBtn,
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT),
      )
    }

    installSwipeToDismiss()
  }

  fun show() {
    val bottomMargin = computeBottomMargin()
    val inColumn = AndroidNavigationChrome.barInSidebar && AndroidNavigationChrome.sidebarCardWidthPx > 0
    val params = if (inColumn) {
      val maxW = (AndroidNavigationChrome.sidebarCardWidthPx - context.dpPx(24f)).coerceAtLeast(context.dpPx(180f))
      FrameLayout.LayoutParams(maxW, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.START or Gravity.BOTTOM).apply {
        leftMargin = AndroidNavigationChrome.sidebarCardLeftPx + context.dpPx(12f)
        this.bottomMargin = bottomMargin
      }
    } else {
      val maxW = (root.width - context.dpPx(32f)).coerceAtMost(context.dpPx(360f)).coerceAtLeast(context.dpPx(220f))
      FrameLayout.LayoutParams(maxW, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER_HORIZONTAL or Gravity.BOTTOM).apply {
        this.bottomMargin = bottomMargin
      }
    }
    root.addView(pill, params)
    pill.alpha = 0f
    pill.translationY = context.dpPx(22f).toFloat()
    pill.scaleX = 0.94f
    pill.scaleY = 0.94f
    pill.animate()
      .alpha(1f)
      .translationY(0f)
      .scaleX(1f)
      .scaleY(1f)
      .setDuration(260L)
      .setInterpolator(APPLE_SPRING_EASE)
      .start()
    handler.postDelayed(autoDismiss, AUTO_DISMISS_MS)
  }

  fun dismiss() {
    if (dismissed) return
    dismissed = true
    handler.removeCallbacks(autoDismiss)
    settleAnim?.cancel()
    pill.animate().cancel()
    pill.animate()
      .alpha(0f)
      .translationY(context.dpPx(16f).toFloat())
      .setDuration(170L)
      .setInterpolator(DecelerateInterpolator())
      .withEndAction {
        (pill.parent as? ViewGroup)?.removeView(pill)
        onDismiss()
      }
      .start()
  }

  fun dismissImmediately() {
    if (dismissed) return
    dismissed = true
    handler.removeCallbacks(autoDismiss)
    settleAnim?.cancel()
    pill.animate().cancel()
    (pill.parent as? ViewGroup)?.removeView(pill)
  }

  private fun computeBottomMargin(): Int {
    val nav = ViewCompat.getRootWindowInsets(root)?.getInsets(WindowInsetsCompat.Type.navigationBars())?.bottom ?: 0
    val bar = AndroidNavigationChrome.bottomBar?.get()?.takeIf { it.isShown }
    if (bar != null) {
      val rootLoc = IntArray(2)
      val barLoc = IntArray(2)
      root.getLocationInWindow(rootLoc)
      bar.getLocationInWindow(barLoc)
      val barFromBottom = (rootLoc[1] + root.height) - barLoc[1]
      if (barFromBottom > 0) return barFromBottom + context.dpPx(14f)
    }
    return nav + context.dpPx(24f)
  }

  @SuppressLint("ClickableViewAccessibility")
  private fun installSwipeToDismiss() {
    val config = ViewConfiguration.get(context)
    var downX = 0f
    var dragging = false
    var velocity: VelocityTracker? = null
    pill.setOnTouchListener { _, event ->
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          settleAnim?.cancel()
          handler.removeCallbacks(autoDismiss)
          downX = event.rawX - dragX
          dragging = dragX != 0f
          velocity = VelocityTracker.obtain().also { it.addMovement(event) }
          true
        }
        MotionEvent.ACTION_MOVE -> {
          velocity?.addMovement(event)
          val dx = event.rawX - downX
          if (!dragging && abs(dx) > config.scaledTouchSlop) {
            dragging = true
            downX += if (dx > 0) config.scaledTouchSlop else -config.scaledTouchSlop
          }
          if (dragging) {
            dragX = event.rawX - downX
            pill.translationX = dragX
            pill.alpha = (1f - abs(dragX) / pill.width.coerceAtLeast(1)).coerceIn(0f, 1f)
          }
          true
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
          val tracker = velocity
          velocity = null
          tracker?.addMovement(event)
          tracker?.computeCurrentVelocity(1000)
          val vx = tracker?.xVelocity ?: 0f
          tracker?.recycle()
          val flung = event.actionMasked == MotionEvent.ACTION_UP &&
            abs(vx) > config.scaledMinimumFlingVelocity * 4 && (dragX == 0f || vx * dragX > 0)
          if (dragging && (abs(dragX) > pill.width * 0.45f || flung)) {
            val dir = if (dragX != 0f) Math.signum(dragX) else Math.signum(vx)
            settleAnim = ValueAnimator.ofFloat(dragX, dir * pill.width).apply {
              duration = 180L
              interpolator = APPLE_SPRING_EASE
              addUpdateListener {
                dragX = it.animatedValue as Float
                pill.translationX = dragX
                pill.alpha = (1f - abs(dragX) / pill.width.coerceAtLeast(1)).coerceIn(0f, 1f)
              }
              addListener(object : AnimatorListenerAdapter() {
                override fun onAnimationEnd(animation: Animator) = dismiss()
              })
              start()
            }
          } else {
            handler.postDelayed(autoDismiss, AUTO_DISMISS_MS)
            if (dragX != 0f) {
              settleAnim = ValueAnimator.ofFloat(dragX, 0f).apply {
                duration = 200L
                interpolator = APPLE_SPRING_EASE
                addUpdateListener {
                  dragX = it.animatedValue as Float
                  pill.translationX = dragX
                  pill.alpha = (1f - abs(dragX) / pill.width.coerceAtLeast(1)).coerceIn(0f, 1f)
                }
                start()
              }
            }
          }
          dragging = false
          true
        }
        else -> false
      }
    }
  }

  companion object {
    private const val AUTO_DISMISS_MS = 3200L
  }
}
