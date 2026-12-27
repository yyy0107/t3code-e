package com.margelo.nitro.app.t3uikit

import android.graphics.PorterDuff
import android.widget.ImageView
import com.margelo.nitro.navigation.AndroidNavigationChrome
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState

class HybridSymbolIconView
private constructor(
  private val imageView: ImageView,
  override val nativeState: ViewState,
) : HybridSymbolIconViewSpec(), NativeView, ViewOperations by nativeState {
  override var name: String = ""
    set(value) {
      if (field == value) return
      field = value
      if (value.isEmpty()) {
        imageView.setImageDrawable(null)
        return
      }
      val drawable = T3Menu.menuIcon(value) ?: "ic_pierre_circle_question"
      val id = resourceIds.getOrPut(drawable) {
        imageView.resources.getIdentifier(drawable, "drawable", imageView.context.packageName)
      }
      imageView.setImageResource(id)
    }

  // Icon.tsx supplies the padded frame, including on size changes.
  override var size: Double = 18.0
  override var color: String = ""
    set(value) {
      if (field == value) return
      field = value
      val tint = parseCssColor(value) ?: AndroidNavigationChrome.paletteFor(imageView.context).headerFg
      imageView.setColorFilter(tint, PorterDuff.Mode.SRC_IN)
    }

  init {
    nativeState.bind(this)
  }

  companion object : HybridSymbolIconViewSpec.Companion {
    private val resourceIds = mutableMapOf<String, Int>()

    override fun constructor(): HybridSymbolIconView {
      val view = ImageView(AndroidHost.context)
      return HybridSymbolIconView(view, ViewState(view))
    }
  }
}
