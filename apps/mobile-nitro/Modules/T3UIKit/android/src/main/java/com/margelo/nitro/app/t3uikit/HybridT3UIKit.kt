package com.margelo.nitro.app.t3uikit

import android.Manifest
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.content.res.Resources
import android.graphics.Rect
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.text.Editable
import android.text.TextWatcher
import android.util.Base64
import android.util.TypedValue
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.webkit.MimeTypeMap
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.fragment.app.FragmentActivity
import com.google.android.material.bottomsheet.BottomSheetBehavior
import com.google.android.material.bottomsheet.BottomSheetDialog
import com.margelo.nitro.core.ArrayBuffer
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.Promise
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.navigation.AndroidNavigationChrome
import com.margelo.nitro.navigation.LiquidGlassSurface
import com.margelo.nitro.renderer.ActivityAttachment
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.HybridViewController
import com.margelo.nitro.renderer.HybridViewControllerSpec
import com.margelo.nitro.renderer.ListScrollActivity
import com.margelo.nitro.renderer.TextInputColors
import com.margelo.nitro.renderer.TextInputTheme
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.time.Instant
import java.util.Locale
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlin.coroutines.resume
import kotlin.math.max
import org.json.JSONObject

class HybridT3UIKit : HybridT3UIKitSpec(), ActivityAttachment {
  init {
    AndroidHost.register(this)
    mainHandler.post {
      runCatching { AndroidHost.activity }.getOrNull()?.let { activity ->
        styleTabBar(activity)
        AndroidHitchMonitor.attach(activity)
      }
    }
  }

  override fun onActivityAttached(activity: FragmentActivity) {
    mainHandler.post {
      styleTabBar(activity)
      AndroidHitchMonitor.attach(activity)
      // A recreated Activity holds the camera's result under the same key until it is re-registered.
      pendingCapture?.let { registerCapture(activity, it) }
    }
  }

  override fun onActivityDetached() {
    AndroidHitchMonitor.detach()
  }
  override fun dismiss() {
    mainHandler.post {
      val activity = runCatching { AndroidHost.activity }.getOrNull() ?: return@post
      val focused = activity.currentFocus
      val token = focused?.windowToken ?: activity.window.decorView.windowToken
      val imm = activity.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
      imm?.hideSoftInputFromWindow(token, 0)
      focused?.clearFocus()
    }
  }

  override fun presentSheet(
    content: HybridViewControllerSpec,
    title: String,
    searchPlaceholder: String,
    onSearchTextChanged: Callback<(text: String) -> Unit>,
    onDismiss: Callback<() -> Unit>,
    onConfirm: Callback<() -> Unit>?,
  ) {
    val controller = content as? HybridViewController ?: return
    mainHandler.post {
      val activity = runCatching { AndroidHost.activity }.getOrNull() ?: return@post
      dismissActiveSheet()

      val density = activity.resources.displayMetrics.density
      val dp = { value: Int -> (value * density).toInt() }
      // The React content paints the app theme, so the native header around it uses the same palette.
      val palette = AndroidNavigationChrome.paletteFor(activity)

      val dialog = object : BottomSheetDialog(activity) {
        override fun dispatchKeyEvent(event: KeyEvent): Boolean {
          if (handleHardwareKeyEvent(event)) return true
          return super.dispatchKeyEvent(event)
        }
      }
      val root = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        layoutParams = ViewGroup.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT,
          ViewGroup.LayoutParams.MATCH_PARENT,
        )
      }

      val handle = AndroidNavigationChrome.createAppleGrabberView(activity)
      root.addView(
        handle,
        LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT,
          ViewGroup.LayoutParams.WRAP_CONTENT,
        ),
      )

      val header = FrameLayout(activity).apply {
        setPadding(dp(16), dp(4), dp(16), dp(8))
        visibility = if (title.isEmpty()) View.GONE else View.VISIBLE
      }
      val closeBtn = ImageButton(activity).apply {
        val glass = LiquidGlassSurface.GlassDrawable(palette.dark, density, dp(18).toFloat())
        background = glass
        scaleType = ImageView.ScaleType.CENTER_INSIDE
        contentDescription = cancelTitle
        val closeRes = activity.resources.getIdentifier("ic_t3_close", "drawable", activity.packageName)
        if (closeRes != 0) {
          setImageDrawable(activity.getDrawable(closeRes)?.mutate()?.apply { setTint(palette.headerFg) })
        }
        setOnClickListener { dialog.dismiss() }
      }
      val titleView = TextView(activity).apply {
        text = title
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
        typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
        letterSpacing = -0.015f
        gravity = Gravity.CENTER
        setTextColor(palette.headerFg)
      }
      header.addView(
        closeBtn,
        FrameLayout.LayoutParams(dp(36), dp(36), Gravity.CENTER_VERTICAL or Gravity.START),
      )
      header.addView(
        titleView,
        FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER).apply {
          marginStart = dp(48)
          marginEnd = dp(48)
        },
      )
      if (onConfirm != null) {
        header.addView(
          confirmButton(activity) {
            onConfirm.callAndForget()
            dialog.dismiss()
          },
          FrameLayout.LayoutParams(dp(36), dp(36), Gravity.CENTER_VERTICAL or Gravity.END),
        )
      }
      root.addView(
        header,
        LinearLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT,
          ViewGroup.LayoutParams.WRAP_CONTENT,
        ),
      )

      if (searchPlaceholder.isNotEmpty()) {
        // Apple UISearchBar capsule: sleek 38dp translucent pill with magnifying glass and tinted clear button.
        val searchPill = FrameLayout(activity).apply {
          background = GradientDrawable().apply {
            cornerRadius = dp(19).toFloat()
            setColor(if (palette.dark) 0x26FFFFFF else 0x12000000)
          }
        }
        val searchIcon = ImageView(activity).apply {
          val iconRes = activity.resources.getIdentifier("ic_t3_search", "drawable", activity.packageName)
          if (iconRes != 0) {
            setImageDrawable(activity.getDrawable(iconRes)?.mutate()?.apply { setTint(palette.headerMuted) })
          }
          scaleType = ImageView.ScaleType.FIT_CENTER
        }
        val clearWrap = FrameLayout(activity).apply {
          visibility = View.INVISIBLE
          alpha = 0f
          contentDescription = "Clear search"
          val badge = ImageView(activity).apply {
            val closeRes = activity.resources.getIdentifier("ic_t3_close", "drawable", activity.packageName)
            if (closeRes != 0) {
              setImageDrawable(activity.getDrawable(closeRes)?.mutate()?.apply {
                setTint(if (palette.dark) 0xFF1C1C1E.toInt() else 0xFFFFFFFF.toInt())
              })
            }
            scaleType = ImageView.ScaleType.FIT_CENTER
            val p = dp(3)
            setPadding(p, p, p, p)
            background = GradientDrawable().apply {
              shape = GradientDrawable.OVAL
              setColor(if (palette.dark) 0xFF8E8E93.toInt() else 0xFFAEAEB2.toInt())
            }
          }
          addView(badge, FrameLayout.LayoutParams(dp(18), dp(18), Gravity.CENTER))
        }
        val search = EditText(activity).apply {
          hint = searchPlaceholder
          isSingleLine = true
          imeOptions = EditorInfo.IME_ACTION_SEARCH
          setTextSize(TypedValue.COMPLEX_UNIT_SP, 15.5f)
          setTextColor(palette.headerFg)
          setHintTextColor(palette.headerMuted)
          background = null
          setPadding(0, 0, 0, 0)
          addTextChangedListener(
            object : TextWatcher {
              override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
              override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
              override fun afterTextChanged(s: Editable?) {
                val text = s?.toString() ?: ""
                val show = text.isNotEmpty()
                if (show && clearWrap.visibility != View.VISIBLE) {
                  clearWrap.visibility = View.VISIBLE
                  clearWrap.animate().alpha(1f).setDuration(120L).start()
                } else if (!show && clearWrap.visibility == View.VISIBLE) {
                  clearWrap.animate().alpha(0f).setDuration(100L).withEndAction {
                    clearWrap.visibility = View.INVISIBLE
                  }.start()
                }
                onSearchTextChanged.callAndForget(text)
              }
            },
          )
        }
        clearWrap.setOnClickListener { search.setText("") }
        searchPill.addView(
          searchIcon,
          FrameLayout.LayoutParams(dp(17), dp(17), Gravity.CENTER_VERTICAL or Gravity.START).apply {
            marginStart = dp(12)
          },
        )
        searchPill.addView(
          search,
          FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT).apply {
            marginStart = dp(36)
            marginEnd = dp(36)
          },
        )
        searchPill.addView(
          clearWrap,
          FrameLayout.LayoutParams(dp(36), dp(36), Gravity.CENTER_VERTICAL or Gravity.END),
        )
        root.addView(
          searchPill,
          LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(38),
          ).apply { setMargins(dp(16), dp(2), dp(16), dp(10)) },
        )
      }

      val contentView = controller.rootState.view
      (contentView.parent as? ViewGroup)?.removeView(contentView)
      // BottomSheetBehavior hands drags to its first scrolling child only and takes the rest for
      // itself, so a second list (the model picker's, beside its provider rail) never scrolled.
      val host = object : FrameLayout(activity) {
        override fun dispatchTouchEvent(event: MotionEvent): Boolean {
          when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
              val lists = ArrayList<View>()
              collectScrollingChildren(this, lists)
              val touched = lists.firstOrNull { list ->
                val bounds = Rect()
                list.getGlobalVisibleRect(bounds) &&
                  bounds.contains(event.rawX.toInt(), event.rawY.toInt())
              }
              dialog.behavior.isDraggable = touched == null || touched === lists.first()
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> dialog.behavior.isDraggable = true
          }
          return super.dispatchTouchEvent(event)
        }
      }
      host.addView(
        contentView,
        FrameLayout.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT,
          ViewGroup.LayoutParams.MATCH_PARENT,
        ),
      )
      root.addView(
        host,
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f),
      )

      dialog.setContentView(root)
      dialog.setOnShowListener {
        val sheet = dialog.findViewById<View>(com.google.android.material.R.id.design_bottom_sheet)
        if (sheet != null) {
          val maxHeight = (activity.window.decorView.height * 0.85).toInt()
          sheet.layoutParams.height = maxHeight
          sheet.requestLayout()
          dialog.behavior.peekHeight = maxHeight
          dialog.behavior.state = BottomSheetBehavior.STATE_EXPANDED
          dialog.behavior.skipCollapsed = true
          AndroidNavigationChrome.styleSheetSurface(sheet)
        }
      }
      dialog.setOnDismissListener {
        // A stale sheet can dismiss after a newer one has taken the content.
        if (contentView.parent === host) host.removeView(contentView)
        if (activeSheet === dialog) activeSheet = null
        onDismiss.callAndForget()
      }
      activeSheet = dialog
      dialog.show()
    }
  }

  private fun resolveConfirmColors(context: Context): Pair<Int, Int> {
    val isDark =
      (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
        Configuration.UI_MODE_NIGHT_YES
    return confirmColors
      ?: if (isDark) 0xFF0A84FF.toInt() to 0xFFFFFFFF.toInt() else 0xFF007AFF.toInt() to 0xFFFFFFFF.toInt()
  }

  // Apple sheet confirm: a checkmark on a crisp accent circle.
  private fun confirmButton(context: Context, onPress: () -> Unit): ImageButton {
    val (bg, fg) = resolveConfirmColors(context)
    return ImageButton(context).apply {
      background = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(bg)
      }
      scaleType = ImageView.ScaleType.CENTER_INSIDE
      contentDescription = context.getString(android.R.string.ok)
      val iconRes = context.resources.getIdentifier("ic_t3_check", "drawable", context.packageName)
      if (iconRes != 0) {
        setImageDrawable(
          context.resources.getDrawable(iconRes, context.theme)?.mutate()?.apply {
            setTint(fg)
          },
        )
      }
      setOnClickListener { onPress() }
    }
  }

  // In the order BottomSheetBehavior searches, so the first is the one it lets scroll.
  private fun collectScrollingChildren(view: View, into: MutableList<View>) {
    if (view.visibility != View.VISIBLE) return
    if (view.isNestedScrollingEnabled) {
      into.add(view)
      return
    }
    if (view is ViewGroup) {
      for (index in 0 until view.childCount) collectScrollingChildren(view.getChildAt(index), into)
    }
  }

  override fun dismissSheet() {
    mainHandler.post { dismissActiveSheet() }
  }

  // A sheet left open across an activity recreation (a theme change) has lost its window, and
  // dismissing it then throws.
  private fun dismissActiveSheet() {
    val sheet = activeSheet ?: return
    activeSheet = null
    runCatching { sheet.dismiss() }
  }

  override fun installComposeTab(
    title: String,
    systemImage: String,
    selectedSystemImages: Array<String>,
    onPress: Callback<() -> Unit>,
  ) {
    composeTabCallback = onPress
    AndroidNavigationChrome.setComposeAction(title) { onPress.callAndForget() }
  }

  override fun setAlertButtonTitles(cancel: String, ok: String) {
    cancelTitle = cancel
    okTitle = ok
  }

  override fun setComposeTabHidden(hidden: Boolean) {
    AndroidNavigationChrome.setTabBarHidden(hidden)
  }

  override fun setComposeFabShown(shown: Boolean) {
    AndroidNavigationChrome.setComposeFabShown(shown)
  }

  override fun chooseOption(title: String, options: Array<ChoiceOption>): Promise<Double> =
    Promise.async {
      suspendCancellableCoroutine { cont ->
        mainHandler.post {
          val activity = runCatching { AndroidHost.activity }.getOrNull()
          if (activity == null) {
            if (cont.isActive) cont.resume(-1.0)
            return@post
          }
          var resolved = false
          val dialog = AppleActionSheet.show(
            activity = activity,
            title = title,
            options = options,
            cancelTitle = cancelTitle,
            onChoice = { which ->
              if (!resolved) {
                resolved = true
                if (cont.isActive) cont.resume(which.toDouble())
              }
            },
            onDismiss = {
              if (!resolved && cont.isActive) {
                resolved = true
                cont.resume(-1.0)
              }
            },
          )
          cont.invokeOnCancellation { mainHandler.post { runCatching { dialog.dismiss() } } }
        }
      }
    }

  override fun cameraPermission(): String {
    val context = AndroidHost.context
    if (!context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) {
      return "restricted"
    }
    if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
      PackageManager.PERMISSION_GRANTED
    ) {
      return "granted"
    }
    val prefs = context.getSharedPreferences(PERMS_PREFS, Context.MODE_PRIVATE)
    val askedBefore = prefs.getBoolean(KEY_ASKED_CAMERA, false)
    if (!askedBefore) return "undetermined"
    val activity = runCatching { AndroidHost.activity }.getOrNull()
    val canAskAgain = activity != null &&
      ActivityCompat.shouldShowRequestPermissionRationale(activity, Manifest.permission.CAMERA)
    return if (canAskAgain) "undetermined" else "denied"
  }

  override fun requestCameraPermission(): Promise<Boolean> =
    Promise.async {
      val context = AndroidHost.context
      if (!context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) {
        return@async false
      }
      if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
        PackageManager.PERMISSION_GRANTED
      ) {
        return@async true
      }
      suspendCancellableCoroutine { cont ->
        mainHandler.post {
          val activity = runCatching { AndroidHost.activity }.getOrNull()
          if (activity == null) {
            if (cont.isActive) cont.resume(false)
            return@post
          }
          context.getSharedPreferences(PERMS_PREFS, Context.MODE_PRIVATE)
            .edit().putBoolean(KEY_ASKED_CAMERA, true).apply()
          val key = "t3_uikit_camera_${requestSeq.incrementAndGet()}"
          val launcher = activity.activityResultRegistry.register(
            key,
            ActivityResultContracts.RequestPermission(),
          ) { granted ->
            if (cont.isActive) cont.resume(granted)
          }
          cont.invokeOnCancellation { mainHandler.post { launcher.unregister() } }
          launcher.launch(Manifest.permission.CAMERA)
        }
      }
    }

  override fun alert(title: String, message: String, buttons: Array<AlertButton>): Promise<Double> =
    Promise.async {
      suspendCancellableCoroutine { cont ->
        mainHandler.post {
          val activity = runCatching { AndroidHost.activity }.getOrNull()
          if (activity == null) {
            if (cont.isActive) cont.resume(-1.0)
            return@post
          }
          var resolved = false
          val resolvedButtons = if (buttons.isEmpty()) {
            listOf(
              AppleDialogButton(okTitle, "default") {
                if (!resolved) {
                  resolved = true
                  if (cont.isActive) cont.resume(0.0)
                }
              },
            )
          } else {
            buttons.mapIndexed { index, button ->
              AppleDialogButton(button.title, button.style) {
                if (!resolved) {
                  resolved = true
                  if (cont.isActive) cont.resume(index.toDouble())
                }
              }
            }
          }
          val dialog = AppleAlertDialog.show(
            activity = activity,
            title = title,
            message = message,
            buttons = resolvedButtons,
            onDismiss = {
              if (!resolved && cont.isActive) {
                resolved = true
                cont.resume(-1.0)
              }
            },
          )
          cont.invokeOnCancellation { mainHandler.post { runCatching { dialog.dismiss() } } }
        }
      }
    }

  override fun confirm(
    title: String,
    message: String,
    actionTitle: String,
    destructive: Boolean,
  ): Promise<Boolean> =
    Promise.async {
      suspendCancellableCoroutine { cont ->
        mainHandler.post {
          val activity = runCatching { AndroidHost.activity }.getOrNull()
          if (activity == null) {
            if (cont.isActive) cont.resume(false)
            return@post
          }
          var resolved = false
          val buttons = buildList {
            add(
              AppleDialogButton(if (actionTitle.isEmpty()) okTitle else cancelTitle, "cancel") {
                if (!resolved) {
                  resolved = true
                  if (cont.isActive) cont.resume(false)
                }
              },
            )
            if (actionTitle.isNotEmpty()) {
              add(
                AppleDialogButton(actionTitle, if (destructive) "destructive" else "default") {
                  if (!resolved) {
                    resolved = true
                    if (cont.isActive) cont.resume(true)
                  }
                },
              )
            }
          }
          val dialog = AppleAlertDialog.show(
            activity = activity,
            title = title,
            message = message,
            buttons = buttons,
            onDismiss = {
              if (!resolved && cont.isActive) {
                resolved = true
                cont.resume(false)
              }
            },
          )
          cont.invokeOnCancellation { mainHandler.post { runCatching { dialog.dismiss() } } }
        }
      }
    }

  override fun shareURL(url: String) {
    mainHandler.post {
      val activity = runCatching { AndroidHost.activity }.getOrNull() ?: return@post
      val intent = Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(Intent.EXTRA_TEXT, url)
      }
      activity.startActivity(Intent.createChooser(intent, null))
    }
  }

  override fun shareFile(base64: String, fileName: String): Promise<Boolean> =
    Promise.async {
      val bytes = withContext(Dispatchers.IO) { Base64.decode(base64, Base64.DEFAULT) }
      val safeName = fileName.replace(Regex("[^A-Za-z0-9._-]"), "_").ifBlank { "shared-file" }
      val dir = File(AndroidHost.context.cacheDir, "t3code/shared").apply { mkdirs() }
      val file = File(dir, safeName)
      withContext(Dispatchers.IO) { file.writeBytes(bytes) }
      suspendCancellableCoroutine { cont ->
        mainHandler.post {
          val activity = runCatching { AndroidHost.activity }.getOrNull()
          if (activity == null) {
            if (cont.isActive) cont.resume(false)
            return@post
          }
          val ok = runCatching {
            val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
            val ext = safeName.substringAfterLast('.', "").lowercase(Locale.ROOT)
            val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "*/*"
            val intent = Intent(Intent.ACTION_SEND).apply {
              type = mime
              putExtra(Intent.EXTRA_STREAM, uri)
              putExtra(Intent.EXTRA_SUBJECT, safeName)
              addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            activity.startActivity(Intent.createChooser(intent, safeName))
            true
          }.getOrDefault(false)
          if (cont.isActive) cont.resume(ok)
        }
      }
    }

  override fun saveToMediaLibrary(
    url: String,
    mimeType: String,
    name: String,
    toastMessage: String,
  ): Promise<Unit> =
    Promise.async {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
        error("Saving to the gallery needs Android 10 or later.")
      }
      val baseMime = mimeType.substringBefore(';').trim().lowercase(Locale.ROOT)
      val video = baseMime.startsWith("video/")
      val kind = if (video) "video" else "image"
      val context = AndroidHost.context
      withContext(Dispatchers.IO) {
        val resolver = context.contentResolver
        val safeName = name.substringAfterLast('/').ifBlank { if (video) "video.mp4" else "image.png" }
        val values = ContentValues().apply {
          put(MediaStore.MediaColumns.DISPLAY_NAME, safeName)
          put(MediaStore.MediaColumns.MIME_TYPE, baseMime)
          put(
            MediaStore.MediaColumns.RELATIVE_PATH,
            "${if (video) Environment.DIRECTORY_MOVIES else Environment.DIRECTORY_PICTURES}/T3 Code",
          )
          put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val collection = if (video) {
          MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        } else {
          MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        }
        val target =
          resolver.insert(collection, values)
            ?: error("Could not create the $kind in the gallery.")
        runCatching {
          val parsed = Uri.parse(url)
          if (parsed.scheme == "http" || parsed.scheme == "https") {
            val connection = (URL(url).openConnection() as HttpURLConnection).apply {
              connectTimeout = 15_000
              readTimeout = 60_000
              instanceFollowRedirects = true
            }
            try {
              val status = connection.responseCode
              if (status !in 200..299) {
                error("Could not download the $kind ($status).")
              }
              connection.inputStream.use { from ->
                val output = resolver.openOutputStream(target) ?: error("Could not write the $kind.")
                output.use { from.copyTo(it) }
              }
            } finally {
              connection.disconnect()
            }
          } else {
            val input = resolver.openInputStream(parsed) ?: error("The $kind is no longer available.")
            input.use { from ->
              val output = resolver.openOutputStream(target) ?: error("Could not write the $kind.")
              output.use { from.copyTo(it) }
            }
          }
          resolver.update(
            target,
            ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) },
            null,
            null,
          )
        }.onFailure {
          resolver.delete(target, null, null)
          throw it
        }
      }
      if (toastMessage.isNotBlank()) {
        mainHandler.post {
          Toast.makeText(context, toastMessage, Toast.LENGTH_SHORT).show()
        }
      }
    }

  override fun prompt(
    title: String,
    message: String,
    placeholder: String,
    initialValue: String,
    confirmTitle: String,
  ): Promise<String?> =
    Promise.async {
      suspendCancellableCoroutine { cont ->
        mainHandler.post {
          val activity = runCatching { AndroidHost.activity }.getOrNull()
          if (activity == null) {
            if (cont.isActive) cont.resume(null)
            return@post
          }
          var resolved = false
          lateinit var dialog: android.app.Dialog
          dialog = AppleAlertDialog.show(
            activity = activity,
            title = title,
            message = message,
            fields = listOf(AppleDialogField(label = placeholder, placeholder = placeholder, initialValue = initialValue)),
            buttons = listOf(
              AppleDialogButton(cancelTitle, "cancel") {
                if (!resolved) {
                  resolved = true
                  if (cont.isActive) cont.resume(null)
                }
              },
              AppleDialogButton(confirmTitle, "default") {
                if (!resolved) {
                  resolved = true
                  val value = AppleAlertDialog.readFieldValues(dialog).firstOrNull() ?: ""
                  if (cont.isActive) cont.resume(value)
                }
              },
            ),
            onDismiss = {
              if (!resolved && cont.isActive) {
                resolved = true
                cont.resume(null)
              }
            },
          )
          cont.invokeOnCancellation { mainHandler.post { runCatching { dialog.dismiss() } } }
        }
      }
    }

  // Android has no color picker of its own, so ColorRow opens a sheet of swatches instead.
  override fun pickColor(
    title: String,
    color: String,
    onChange: Callback<(color: String) -> Unit>,
    onClose: Callback<() -> Unit>,
  ) {
    onClose.callAndForget()
  }

  override fun promptSecrets(
    title: String,
    message: String,
    fields: Array<SecretPromptField>,
    confirmTitle: String,
  ): Promise<Array<String>?> =
    Promise.async {
      suspendCancellableCoroutine { cont ->
        mainHandler.post {
          val activity = runCatching { AndroidHost.activity }.getOrNull()
          if (activity == null) {
            if (cont.isActive) cont.resume(null)
            return@post
          }
          var resolved = false
          lateinit var dialog: android.app.Dialog
          dialog = AppleAlertDialog.show(
            activity = activity,
            title = title,
            message = message,
            fields = fields.map { f ->
              AppleDialogField(label = f.label, placeholder = f.placeholder.ifEmpty { f.label }, secure = f.secure)
            },
            requireAllFieldsFilled = true,
            buttons = listOf(
              AppleDialogButton(cancelTitle, "cancel") {
                AppleAlertDialog.clearFields(dialog)
                if (!resolved) {
                  resolved = true
                  if (cont.isActive) cont.resume(null)
                }
              },
              AppleDialogButton(confirmTitle, "default") {
                val values = AppleAlertDialog.readFieldValues(dialog).toTypedArray()
                AppleAlertDialog.clearFields(dialog)
                if (!resolved) {
                  resolved = true
                  if (cont.isActive) cont.resume(values)
                }
              },
            ),
            onDismiss = {
              AppleAlertDialog.clearFields(dialog)
              if (!resolved && cont.isActive) {
                resolved = true
                cont.resume(null)
              }
            },
          )
          cont.invokeOnCancellation { mainHandler.post { runCatching { dialog.dismiss() } } }
        }
      }
    }

  override fun pickDate(
    title: String,
    confirmTitle: String,
    initialIso: String,
    minimumIso: String,
  ): Promise<String?> =
    Promise.async {
      val initialInstant = runCatching { Instant.parse(initialIso) }.getOrNull() ?: Instant.now()
      val minInstant = runCatching { Instant.parse(minimumIso) }.getOrNull()
      suspendCancellableCoroutine { cont ->
        mainHandler.post {
          val activity = runCatching { AndroidHost.activity }.getOrNull()
          if (activity == null) {
            if (cont.isActive) cont.resume(null)
            return@post
          }
          val (confirmBg, confirmFg) = resolveConfirmColors(activity)
          val sheet = AppleDateTimeSheet.show(
            activity = activity,
            title = title,
            initialInstant = initialInstant,
            minInstant = minInstant,
            confirmBg = confirmBg,
            confirmFg = confirmFg,
          ) { chosenIso ->
            if (cont.isActive) cont.resume(chosenIso)
          }
          cont.invokeOnCancellation { mainHandler.post { runCatching { sheet.dismiss() } } }
        }
      }
    }

  override fun showToast(
    message: String,
    actionTitle: String,
    inSidebar: Boolean,
    onAction: Callback<() -> Unit>,
    onDismiss: Callback<() -> Unit>,
  ) {
    mainHandler.post {
      val activity = runCatching { AndroidHost.activity }.getOrNull() ?: return@post
      val root = activity.findViewById<ViewGroup>(android.R.id.content) ?: return@post
      activeToast?.dismissImmediately()
      lateinit var toast: AppleFloatingToast
      toast = AppleFloatingToast(
        root = root,
        message = message,
        actionTitle = actionTitle,
        onAction = { onAction.callAndForget() },
        onDismiss = {
          if (activeToast === toast) activeToast = null
          onDismiss.callAndForget()
        },
      )
      activeToast = toast
      toast.show()
    }
  }

  override fun hideToast() {
    mainHandler.post {
      activeToast?.dismissImmediately()
      activeToast = null
    }
  }

  override fun pickMedia(options: AttachmentPickerOptions): Promise<AttachmentPickResult> =
    Promise.async {
      val limit = options.selectionLimit.toInt().coerceAtLeast(1)
      val mediaType = if (options.includeVideos) {
        ActivityResultContracts.PickVisualMedia.ImageAndVideo
      } else {
        ActivityResultContracts.PickVisualMedia.ImageOnly
      }
      val uris = suspendCancellableCoroutine<List<Uri>> { cont ->
        mainHandler.post {
          val activity = runCatching { AndroidHost.activity }.getOrNull()
          if (activity == null) {
            if (cont.isActive) cont.resume(emptyList())
            return@post
          }
          val key = "t3_uikit_media_${requestSeq.incrementAndGet()}"
          if (limit == 1) {
            val launcher = activity.activityResultRegistry.register(
              key,
              ActivityResultContracts.PickVisualMedia(),
            ) { uri ->
              if (cont.isActive) cont.resume(if (uri != null) listOf(uri) else emptyList())
            }
            cont.invokeOnCancellation { mainHandler.post { launcher.unregister() } }
            launcher.launch(PickVisualMediaRequest(mediaType))
          } else {
            val launcher = activity.activityResultRegistry.register(
              key,
              ActivityResultContracts.PickMultipleVisualMedia(limit),
            ) { list ->
              if (cont.isActive) cont.resume(list)
            }
            cont.invokeOnCancellation { mainHandler.post { launcher.unregister() } }
            launcher.launch(PickVisualMediaRequest(mediaType))
          }
        }
      }
      if (uris.isEmpty()) return@async AttachmentPickResult(emptyArray(), emptyArray())
      withContext(Dispatchers.IO) {
        AttachmentImporter.importUris(AndroidHost.context, uris, options, treatImagesOnlyAsImage = true)
      }
    }

  override fun takePhoto(options: AttachmentPickerOptions): Promise<AttachmentPickResult> =
    Promise.async {
      if (!requestCameraPermission().await()) throw Error("Camera access was denied.")
      val dir = File(AndroidHost.context.cacheDir, "t3code/camera").apply { mkdirs() }
      val id = System.currentTimeMillis()
      val photo = File(dir, "photo-$id.jpg")
      val video = File(dir, "video-$id.mp4")
      try {
        val file = suspendCancellableCoroutine<File?> { cont ->
          mainHandler.post {
            if (!cont.isActive) return@post
            val activity = runCatching { AndroidHost.activity }.getOrNull()
            if (activity == null) {
              cont.resume(null)
              return@post
            }
            composerCamera?.cancel()
            pendingCapture?.let { finishCapture(it, Result.success(false)) }
            if (options.includeVideos && options.maxVideoBytes > 0) {
              try {
                val camera = ComposerCamera(activity, options, cancelTitle, photo, video) { result ->
                  composerCamera = null
                  if (cont.isActive) cont.resumeWith(result)
                }
                composerCamera = camera
                cont.invokeOnCancellation { mainHandler.post { camera.cancel() } }
                camera.show()
              } catch (error: Exception) {
                if (cont.isActive) cont.resumeWith(Result.failure(error))
              }
              return@post
            }
            val capture = PendingCapture { result ->
              if (cont.isActive) cont.resumeWith(result.map { if (it) photo else null })
            }
            cont.invokeOnCancellation { mainHandler.post { finishCapture(capture, Result.success(false)) } }
            try {
              val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", photo)
              pendingCapture = capture
              registerCapture(activity, capture)
              capture.launcher?.launch(uri)
            } catch (error: Exception) {
              finishCapture(capture, Result.failure(error))
            }
          }
        }
        if (file == null || file.length() == 0L) return@async AttachmentPickResult(emptyArray(), emptyArray())
        withContext(Dispatchers.IO) {
          AttachmentImporter.importUris(
            AndroidHost.context,
            listOf(Uri.fromFile(file)),
            options,
            treatImagesOnlyAsImage = true,
          )
        }
      } finally {
        photo.delete()
        video.delete()
      }
    }

  override fun pickDocuments(options: AttachmentPickerOptions): Promise<AttachmentPickResult> =
    Promise.async {
      val uris = suspendCancellableCoroutine<List<Uri>> { cont ->
        mainHandler.post {
          val activity = runCatching { AndroidHost.activity }.getOrNull()
          if (activity == null) {
            if (cont.isActive) cont.resume(emptyList())
            return@post
          }
          val key = "t3_uikit_docs_${requestSeq.incrementAndGet()}"
          val launcher = activity.activityResultRegistry.register(
            key,
            ActivityResultContracts.OpenMultipleDocuments(),
          ) { list ->
            if (cont.isActive) cont.resume(list)
          }
          cont.invokeOnCancellation { mainHandler.post { launcher.unregister() } }
          launcher.launch(arrayOf("*/*"))
        }
      }
      if (uris.isEmpty()) return@async AttachmentPickResult(emptyArray(), emptyArray())
      withContext(Dispatchers.IO) {
        AttachmentImporter.importUris(AndroidHost.context, uris, options, treatImagesOnlyAsImage = false)
      }
    }

  override fun importAttachmentFiles(
    fileURLs: Array<String>,
    options: AttachmentPickerOptions,
  ): Promise<AttachmentPickResult> =
    Promise.async {
      if (fileURLs.isEmpty()) return@async AttachmentPickResult(emptyArray(), emptyArray())
      val uris = fileURLs.map { raw ->
        if (raw.startsWith("file://") || raw.startsWith("content://")) Uri.parse(raw)
        else Uri.fromFile(File(raw))
      }
      withContext(Dispatchers.IO) {
        AttachmentImporter.importUris(AndroidHost.context, uris, options, treatImagesOnlyAsImage = true)
      }
    }

  override fun previewCacheFiles(paths: Array<String>, names: Array<String>, index: Double) {
    mainHandler.post {
      val activity = runCatching { AndroidHost.activity }.getOrNull() ?: return@post
      CacheFilePreviewer.show(activity, paths, names, index.toInt())
    }
  }

  // Android opens images in the ImagePreview screen instead; JS never calls these there.
  override fun presentImageViewer(
    items: Array<ImageViewerItem>,
    selectedIndex: Double,
    labels: ImageViewerLabels,
    onDismiss: Callback<() -> Unit>,
  ) {
    onDismiss.callAndForget()
  }

  override fun updateImageViewer(index: Double, url: String) {}

  override fun impactHaptic() {
    mainHandler.post {
      val activity = runCatching { AndroidHost.activity }.getOrNull() ?: return@post
      activity.window.decorView.performHapticFeedback(HapticFeedbackConstants.CONTEXT_CLICK)
    }
  }

  override fun isHitchRecording(): Boolean = AndroidHitchMonitor.isEnabled(AndroidHost.context)

  override fun setHitchRecording(enabled: Boolean) {
    val activity = runCatching { AndroidHost.activity }.getOrNull()
    AndroidHitchMonitor.setEnabled(AndroidHost.context, activity, enabled)
  }

  override fun hitchReport(): String = AndroidHitchMonitor.report(AndroidHost.context)

  override fun clearHitches() {
    AndroidHitchMonitor.clear()
  }

  override fun preloadSymbols(symbols: Array<SymbolPreload>) {}

  override fun rasterizeSvg(svg: String, pixelSize: Double): Promise<ArrayBuffer> =
    Promise.async {
      val png = withContext(Dispatchers.Default) {
        SvgRasterizer.rasterizeToPng(svg, pixelSize.toInt())
      }
      ArrayBuffer.copy(ByteBuffer.wrap(png))
    }

  override fun videoPoster(url: String, maxEdge: Double): Promise<ArrayBuffer> =
    Promise.async {
      val jpeg = withContext(Dispatchers.IO) {
        val retriever = android.media.MediaMetadataRetriever()
        try {
          if (url.startsWith("file://")) retriever.setDataSource(android.net.Uri.parse(url).path)
          else retriever.setDataSource(url, HashMap())
          val edge = maxEdge.toInt()
          val metadata = { key: Int -> retriever.extractMetadata(key)?.toIntOrNull() ?: 0 }
          val codedWidth = metadata(android.media.MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)
          val codedHeight = metadata(android.media.MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)
          val rotation = metadata(android.media.MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)
          val turned = rotation == 90 || rotation == 270
          val videoWidth = if (turned) codedHeight else codedWidth
          val videoHeight = if (turned) codedWidth else codedHeight
          // The platform enlarges a small frame to fill the box it is given, and the poster's size
          // is read as the video's, so the box is never larger than the video itself.
          val fit =
            if (videoWidth > 0 && videoHeight > 0) {
              minOf(1.0, edge.toDouble() / maxOf(videoWidth, videoHeight))
            } else {
              0.0
            }
          val boxWidth = if (fit > 0.0) maxOf(1, (videoWidth * fit).toInt()) else edge
          val boxHeight = if (fit > 0.0) maxOf(1, (videoHeight * fit).toInt()) else edge
          // A scaled decode keeps a 4K frame from costing tens of MB per poster.
          val frame =
            (if (android.os.Build.VERSION.SDK_INT >= 27) {
              retriever.getScaledFrameAtTime(
                0, android.media.MediaMetadataRetriever.OPTION_CLOSEST_SYNC, boxWidth, boxHeight)
            } else {
              retriever.getFrameAtTime(0)
            }) ?: error("The video has no frame to show.")
          val scale = minOf(1.0, maxEdge / maxOf(frame.width, frame.height))
          val poster =
            if (scale < 1.0) {
              android.graphics.Bitmap.createScaledBitmap(
                frame,
                maxOf(1, (frame.width * scale).toInt()),
                maxOf(1, (frame.height * scale).toInt()),
                true,
              )
            } else {
              frame
            }
          try {
            java.io.ByteArrayOutputStream().also {
              poster.compress(android.graphics.Bitmap.CompressFormat.JPEG, 80, it)
            }.toByteArray()
          } finally {
            if (poster !== frame) poster.recycle()
            frame.recycle()
          }
        } finally {
          retriever.release()
        }
      }
      ArrayBuffer.copy(ByteBuffer.wrap(jpeg))
    }

  override fun setFocusedTextSelection(start: Double, end: Double) {
    mainHandler.post {
      val activity = runCatching { AndroidHost.activity }.getOrNull() ?: return@post
      val edit = activity.currentFocus as? EditText ?: return@post
      val len = edit.text?.length ?: 0
      edit.setSelection(start.toInt().coerceIn(0, len), end.toInt().coerceIn(0, len))
    }
  }

  override fun isListScrolling(): Boolean = ListScrollActivity.isScrolling

  override fun bottomBarLine(): Double? =
    AndroidNavigationChrome.bottomChromeLinePx.takeIf { it >= 0 }
      ?.let { it / Resources.getSystem().displayMetrics.density.toDouble() }

  override fun waitForScrollIdle(): Promise<Unit> {
    if (!ListScrollActivity.isScrolling) return Promise.resolved(Unit)
    return Promise.async {
      suspendCancellableCoroutine { cont ->
        mainHandler.post {
          ListScrollActivity.whenIdle {
            if (cont.isActive) cont.resume(Unit)
          }
        }
      }
    }
  }

  override fun setHardwareKeyboardCommands(
    enabledCommands: Array<String>,
    onCommand: Callback<(command: String) -> Unit>?,
  ) {
    enabledHardwareCommands = enabledCommands.toSet()
    hardwareCommandCallback = onCommand
  }

  // Like apps/mobile's dictation pill: 16 dp above a composer's height over the navigation bar, or
  // above the tab bar and compose button where they reach higher.
  private fun voicePillBottom(decor: View, dp: (Int) -> Int): Int {
    val nav =
      ViewCompat.getRootWindowInsets(decor)?.getInsets(WindowInsetsCompat.Type.navigationBars())?.bottom ?: 0
    var top = nav + dp(72)
    val at = IntArray(2)
    for (chrome in listOfNotNull(AndroidNavigationChrome.bottomBar?.get(), AndroidNavigationChrome.composeFab?.get())) {
      if (!chrome.isShown) continue
      chrome.getLocationInWindow(at)
      top = max(top, decor.height - at[1])
    }
    return top + dp(16)
  }

  override fun showVoicePill(
    phase: String,
    label: String,
    statusLabel: String,
    elapsedText: String,
    retryable: Boolean,
    onCancel: Callback<() -> Unit>,
    onStop: Callback<() -> Unit>,
    onRetry: Callback<() -> Unit>,
  ) {
    mainHandler.post {
      val activity = runCatching { AndroidHost.activity }.getOrNull() ?: return@post
      val decor = activity.window.decorView as? ViewGroup ?: return@post
      val density = activity.resources.displayMetrics.density
      val dp = { value: Int -> (value * density).toInt() }
      val palette = AndroidNavigationChrome.paletteFor(activity)
      val dark = palette.dark
      val fg = palette.headerFg
      val muted = palette.headerMuted
      val danger = if (dark) 0xFFFF453A.toInt() else 0xFFFF3B30.toInt()

      val pill = voicePillView?.takeIf { it.parent === decor } ?: LinearLayout(activity).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        elevation = dp(10).toFloat()
        val params = FrameLayout.LayoutParams(
          ViewGroup.LayoutParams.WRAP_CONTENT,
          dp(38),
          Gravity.END or Gravity.BOTTOM,
        ).apply { marginEnd = dp(12) }
        decor.addView(this, params)
        voicePillView = this
      }
      pill.background = LiquidGlassSurface.GlassDrawable(
        dark = dark,
        density = density,
        cornerRadiusPx = dp(19).toFloat(),
        elevated = true,
      )
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        val shadow = if (dark) 0x88000000.toInt() else 0x30000000
        pill.outlineAmbientShadowColor = shadow
        pill.outlineSpotShadowColor = shadow
      }
      (pill.layoutParams as? FrameLayout.LayoutParams)?.let {
        val bottom = voicePillBottom(decor, dp)
        if (it.bottomMargin != bottom) {
          it.bottomMargin = bottom
          pill.layoutParams = it
        }
      }

      pill.removeAllViews()
      pill.setPadding(dp(10), 0, dp(8), 0)
      val isRecording = phase == "recording"
      val isError = phase == "error"

      // The pill's buttons draw Pierre glyphs, like the rest of the native chrome.
      fun pillButton(icon: String, tint: Int, description: String, onPress: () -> Unit) = ImageView(activity).apply {
        val id = activity.resources.getIdentifier(icon, "drawable", activity.packageName)
        if (id != 0) setImageDrawable(activity.resources.getDrawable(id, activity.theme)?.mutate()?.apply { setTint(tint) })
        contentDescription = description
        setPadding(dp(5), dp(5), dp(5), dp(5))
        layoutParams = LinearLayout.LayoutParams(dp(28), dp(28))
        setOnClickListener { onPress() }
      }
      pill.addView(pillButton("ic_pierre_x", muted, activity.getString(android.R.string.cancel)) { onCancel.callAndForget() })

      val titleView = TextView(activity).apply {
        text = if (isError) statusLabel else if (isRecording) "$label · $elapsedText" else statusLabel
        setTextColor(if (isError) danger else fg)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
        maxWidth = dp(180)
        isSingleLine = true
      }
      pill.addView(titleView)

      if (isRecording) {
        pill.addView(pillButton("ic_pierre_check", fg, activity.getString(android.R.string.ok)) { onStop.callAndForget() })
      } else if (isError && retryable) {
        pill.addView(pillButton("ic_pierre_arrows_clockwise", fg, statusLabel) { onRetry.callAndForget() })
      }
    }
  }

  override fun hideVoicePill() {
    mainHandler.post {
      val pill = voicePillView ?: return@post
      voicePillView = null
      (pill.parent as? ViewGroup)?.removeView(pill)
    }
  }

  override fun setAndroidNavigationStyle(style: String) {
    mainHandler.post {
      applyTextInputColors(style)
      val activity = runCatching { AndroidHost.activity }.getOrNull()
      AndroidNavigationChrome.applyNavigationConfig(style, activity)
    }
  }

  // Nitro UI's TextInput takes no color props, so the theme's colors ride on the chrome config.
  // A bundle that predates them leaves the inputs on the Activity theme.
  private fun applyTextInputColors(config: String) {
    fun color(json: JSONObject, key: String): Int? =
      json.optString(key).takeIf { it.isNotEmpty() }?.let(HybridComposerEditorView::parseColor)
    val json = runCatching { JSONObject(config) }.getOrNull() ?: return
    T3MenuStyle.update(json)
    val text = color(json, "inputText") ?: return
    val placeholder = color(json, "inputPlaceholder") ?: return
    confirmColors = color(json, "prominentAction")?.let { bg ->
      color(json, "prominentActionFg")?.let { fg -> bg to fg }
    }
    val cursor = color(json, "inputCursor") ?: return
    val selection = (cursor and 0x00FFFFFF) or (0x52 shl 24)
    TextInputTheme.colors = TextInputColors(text, placeholder, cursor, selection)
  }


  override fun chromePosture(): String = "phone"

  override fun setOnChromePostureChanged(listener: Callback<(posture: String) -> Unit>?) {
    // iOS-only Duo/iPad chrome posture; Android uses width-driven layout directly.
  }

  private class PendingCapture(val onDone: (Result<Boolean>) -> Unit) {
    var launcher: ActivityResultLauncher<Uri>? = null
  }

  private fun registerCapture(activity: FragmentActivity, capture: PendingCapture) {
    capture.launcher = activity.activityResultRegistry.register(
      CAPTURE_KEY,
      ActivityResultContracts.TakePicture(),
    ) { saved -> finishCapture(capture, Result.success(saved)) }
  }

  private fun finishCapture(capture: PendingCapture, result: Result<Boolean>) {
    if (pendingCapture === capture) pendingCapture = null
    capture.launcher?.unregister()
    capture.launcher = null
    capture.onDone(result)
  }

  companion object : HybridT3UIKitSpec.Companion {
    /**
     * The theme's prominent action background and foreground, for a sheet's confirm button.
     * Shared: the theme reaches one T3UIKit instance and a sheet may open from another.
     */
    @Volatile private var confirmColors: Pair<Int, Int>? = null
    private const val CAPTURE_KEY = "t3_uikit_camera_photo"
    private var composerCamera: ComposerCamera? = null
    @Volatile private var pendingCapture: PendingCapture? = null
    private const val PERMS_PREFS = "com.t3tools.nitrotrial.permissions"
    private const val KEY_ASKED_CAMERA = "asked_camera"
    private val requestSeq = AtomicInteger(0)
    private val mainHandler = Handler(Looper.getMainLooper())
    private var cancelTitle = "Cancel"
    private var okTitle = "OK"
    private var activeToast: AppleFloatingToast? = null
    private var activeSheet: BottomSheetDialog? = null
    private var voicePillView: LinearLayout? = null
    private var enabledHardwareCommands: Set<String> = emptySet()
    private var hardwareCommandCallback: Callback<(command: String) -> Unit>? = null
    var composeTabCallback: Callback<() -> Unit>? = null
      private set

    private var jumpModifierReported = false

    fun handleHardwareKeyEvent(event: KeyEvent): Boolean {
      trackJumpModifier(event)
      if (event.action != KeyEvent.ACTION_DOWN || event.repeatCount != 0) return false
      val callback = hardwareCommandCallback ?: return false
      if (enabledHardwareCommands.isEmpty()) return false
      val command = hardwareCommandFor(event) ?: return false
      if (!enabledHardwareCommands.contains(command)) return false
      if (command == "project.switchBack") {
        val activity = runCatching { AndroidHost.activity }.getOrNull() ?: return false
        if (!activity.hasWindowFocus()) return false
        val text = (activity.currentFocus as? EditText)?.text
        if (text != null && BaseInputConnection.getComposingSpanStart(text) >= 0) return false
      }
      callback.callAndForget(command)
      return true
    }

    /** Reports Ctrl or Meta held on its own, for the thread jump hints. */
    private fun trackJumpModifier(event: KeyEvent) {
      val modifierKey = event.keyCode in JUMP_MODIFIER_KEYS
      // A modifier's own press may not carry its meta state yet.
      val ctrl = event.isCtrlPressed ||
        event.keyCode == KeyEvent.KEYCODE_CTRL_LEFT || event.keyCode == KeyEvent.KEYCODE_CTRL_RIGHT
      val meta = event.isMetaPressed ||
        event.keyCode == KeyEvent.KEYCODE_META_LEFT || event.keyCode == KeyEvent.KEYCODE_META_RIGHT
      val modifierAlone = ctrl != meta && !event.isShiftPressed && !event.isAltPressed
      when {
        event.action == KeyEvent.ACTION_DOWN && modifierKey && modifierAlone -> {
          if (jumpModifierReported || !enabledHardwareCommands.contains("thread.jump.1")) return
          val callback = hardwareCommandCallback ?: return
          jumpModifierReported = true
          callback.callAndForget("threadJumpHold")
        }
        // A digit keeps the hints for the next jump; any other key makes this another shortcut.
        event.action == KeyEvent.ACTION_DOWN &&
          modifierAlone &&
          event.keyCode in KeyEvent.KEYCODE_1..KeyEvent.KEYCODE_9 -> {}
        event.action == KeyEvent.ACTION_DOWN || modifierKey -> releaseJumpModifier()
      }
    }

    /** For a lost window focus, where the modifier's release never arrives. */
    fun releaseJumpModifier() {
      if (!jumpModifierReported) return
      jumpModifierReported = false
      hardwareCommandCallback?.callAndForget("threadJumpRelease")
    }

    private val JUMP_MODIFIER_KEYS = setOf(
      KeyEvent.KEYCODE_CTRL_LEFT,
      KeyEvent.KEYCODE_CTRL_RIGHT,
      KeyEvent.KEYCODE_META_LEFT,
      KeyEvent.KEYCODE_META_RIGHT,
    )

    private fun hardwareCommandFor(event: KeyEvent): String? {
      if (!event.isCtrlPressed && !event.isMetaPressed && !event.isAltPressed && !event.isShiftPressed) {
        return when (event.keyCode) {
          KeyEvent.KEYCODE_DPAD_DOWN -> "paletteNext"
          KeyEvent.KEYCODE_DPAD_UP -> "palettePrevious"
          KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> "paletteSubmit"
          KeyEvent.KEYCODE_ESCAPE -> "paletteDismiss"
          else -> null
        }
      }
      if ((event.isCtrlPressed || event.isMetaPressed) && event.isAltPressed &&
        event.isShiftPressed && event.keyCode == KeyEvent.KEYCODE_F) return "searchFileContents"
      if ((event.isCtrlPressed || event.isMetaPressed) && event.isAltPressed && !event.isShiftPressed) {
        return when (event.keyCode) {
          KeyEvent.KEYCODE_I -> "toggleInspector"
          KeyEvent.KEYCODE_G -> "gitGraph.open"
          else -> null
        }
      }
      val primaryMod = (event.isCtrlPressed || event.isMetaPressed) && !event.isAltPressed
      if (!primaryMod) return null
      if (event.isShiftPressed) {
        return when (event.keyCode) {
          KeyEvent.KEYCODE_F -> "files"
          KeyEvent.KEYCODE_T -> "terminal"
          KeyEvent.KEYCODE_R -> "review"
          KeyEvent.KEYCODE_C -> "copyThreadReference"
          KeyEvent.KEYCODE_H -> "cycleHost"
          KeyEvent.KEYCODE_Y -> "project.switchBack"
          else -> null
        }
      }
      return when (event.keyCode) {
        KeyEvent.KEYCODE_K -> "commandPalette"
        KeyEvent.KEYCODE_N -> "newTask"
        KeyEvent.KEYCODE_F -> "focusSearch"
        KeyEvent.KEYCODE_LEFT_BRACKET -> "back"
        KeyEvent.KEYCODE_BACKSLASH -> "toggleSidebar"
        in KeyEvent.KEYCODE_1..KeyEvent.KEYCODE_9 ->
          "thread.jump.${event.keyCode - KeyEvent.KEYCODE_1 + 1}"
        else -> null
      }
    }

    internal fun styleTabBar(activity: FragmentActivity) {
      AndroidNavigationChrome.applyWindowChrome(activity)
    }

    override fun constructor() = HybridT3UIKit()
  }
}
