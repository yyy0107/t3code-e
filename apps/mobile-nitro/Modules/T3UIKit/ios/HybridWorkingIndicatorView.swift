internal import NitroModules
internal import NitroUIRenderer
internal import UIKit

final class HybridWorkingIndicatorView: HybridWorkingIndicatorViewSpec {
  typealias AllowedChildrenType = Never

  let view = WorkingIndicatorHostView()
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  var animation: String = "spinner" {
    didSet {
      guard animation != oldValue else { return }
      view.animationKind = animation
    }
  }

  var size: Double = 13 {
    didSet {
      guard size != oldValue else { return }
      view.indicatorSize = CGFloat(size)
    }
  }

  var color: String = "" {
    didSet {
      guard color != oldValue else { return }
      view.indicatorColor = cssColor(color) ?? .systemBlue
    }
  }
}

/// Core Animation working indicator running entirely on the iOS render server (60/120fps) with
/// zero JS or main-thread per-frame work. Automatically stops when offscreen, backgrounded, or
/// Reduce Motion is enabled.
final class WorkingIndicatorHostView: UIView {
  private let containerLayer = CALayer()
  private var itemLayers: [CALayer] = []
  private var builtKind: String = ""
  private var builtSize: CGFloat = 0

  var animationKind: String = "spinner" {
    didSet { rebuild() }
  }

  var indicatorSize: CGFloat = 13 {
    didSet { rebuild() }
  }

  var indicatorColor: UIColor = .systemBlue {
    didSet { applyColor() }
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    isOpaque = false
    layer.addSublayer(containerLayer)
    let center = NotificationCenter.default
    for name in [
      UIApplication.didBecomeActiveNotification,
      UIApplication.willResignActiveNotification,
      UIAccessibility.reduceMotionStatusDidChangeNotification,
    ] {
      center.addObserver(self, selector: #selector(syncAnimations), name: name, object: nil)
    }
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  deinit {
    NotificationCenter.default.removeObserver(self)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    syncAnimations()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let side = indicatorSize > 0 ? indicatorSize : min(bounds.width, bounds.height)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    containerLayer.bounds = CGRect(x: 0, y: 0, width: side, height: side)
    containerLayer.position = CGPoint(x: bounds.midX, y: bounds.midY)
    CATransaction.commit()
    if builtSize != side || builtKind != animationKind {
      rebuild()
    }
  }

  private func shouldAnimate() -> Bool {
    animationKind != "none"
      && window != nil
      && UIApplication.shared.applicationState == .active
      && !UIAccessibility.isReduceMotionEnabled
  }

  private func rebuild() {
    let side = indicatorSize > 0 ? indicatorSize : min(bounds.width, bounds.height)
    guard side > 0 else { return }
    builtKind = animationKind
    builtSize = side

    CATransaction.begin()
    CATransaction.setDisableActions(true)
    containerLayer.removeAllAnimations()
    for sub in itemLayers { sub.removeFromSuperlayer() }
    itemLayers.removeAll()
    containerLayer.bounds = CGRect(x: 0, y: 0, width: side, height: side)
    containerLayer.position = CGPoint(x: bounds.midX, y: bounds.midY)

    let strokeWidth = max(1.4, side * 0.135)
    let radius = (side - strokeWidth) / 2
    let center = CGPoint(x: side / 2, y: side / 2)

    switch animationKind {
    case "spinner":
      let arc = CAShapeLayer()
      arc.frame = CGRect(x: 0, y: 0, width: side, height: side)
      arc.path = UIBezierPath(
        arcCenter: center,
        radius: radius,
        startAngle: -.pi / 2,
        endAngle: .pi,
        clockwise: true
      ).cgPath
      arc.fillColor = nil
      arc.lineWidth = strokeWidth
      arc.lineCap = .round
      containerLayer.addSublayer(arc)
      itemLayers = [arc]

    case "dashed", "none":
      let ring = CAShapeLayer()
      ring.frame = CGRect(x: 0, y: 0, width: side, height: side)
      ring.path = UIBezierPath(
        arcCenter: center,
        radius: radius,
        startAngle: -.pi / 2,
        endAngle: 1.5 * .pi,
        clockwise: true
      ).cgPath
      ring.fillColor = nil
      ring.lineWidth = strokeWidth
      ring.lineCap = .round
      let circumference = 2 * .pi * radius
      let segments: CGFloat = 8
      let segment = circumference / segments
      let dash = max(1, segment * 0.44)
      let gap = max(1, segment - dash)
      ring.lineDashPattern = [NSNumber(value: Double(dash)), NSNumber(value: Double(gap))]
      containerLayer.addSublayer(ring)
      itemLayers = [ring]

    case "pulse":
      let halo = CAShapeLayer()
      halo.frame = CGRect(x: 0, y: 0, width: side, height: side)
      let haloRadius = side * 0.36
      halo.path = UIBezierPath(
        arcCenter: center,
        radius: haloRadius,
        startAngle: 0,
        endAngle: 2 * .pi,
        clockwise: true
      ).cgPath
      halo.fillColor = nil
      halo.lineWidth = max(1.25, side * 0.11)
      containerLayer.addSublayer(halo)

      let dot = CAShapeLayer()
      dot.frame = CGRect(x: 0, y: 0, width: side, height: side)
      let dotRadius = max(2, side * 0.21)
      dot.path = UIBezierPath(
        arcCenter: center,
        radius: dotRadius,
        startAngle: 0,
        endAngle: 2 * .pi,
        clockwise: true
      ).cgPath
      containerLayer.addSublayer(dot)
      itemLayers = [halo, dot]

    case "dots":
      let dotSize = max(2.5, side * 0.23)
      let gap = max(1.5, side * 0.11)
      let totalWidth = dotSize * 3 + gap * 2
      let startX = (side - totalWidth) / 2
      let y = (side - dotSize) / 2
      for i in 0..<3 {
        let dot = CALayer()
        dot.frame = CGRect(
          x: startX + CGFloat(i) * (dotSize + gap),
          y: y,
          width: dotSize,
          height: dotSize
        )
        dot.cornerRadius = dotSize / 2
        containerLayer.addSublayer(dot)
        itemLayers.append(dot)
      }

    case "bars":
      let barWidth = max(1.8, side * 0.16)
      let barHeight = max(7, side * 0.76)
      let gap = max(1.6, side * 0.14)
      let totalWidth = barWidth * 3 + gap * 2
      let startX = (side - totalWidth) / 2
      let y = (side - barHeight) / 2
      for i in 0..<3 {
        let bar = CALayer()
        bar.frame = CGRect(
          x: startX + CGFloat(i) * (barWidth + gap),
          y: y,
          width: barWidth,
          height: barHeight
        )
        bar.cornerRadius = barWidth / 2
        containerLayer.addSublayer(bar)
        itemLayers.append(bar)
      }

    default:
      break
    }

    CATransaction.commit()
    applyColor()
    syncAnimations()
  }

  private func applyColor() {
    let cg = indicatorColor.cgColor
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    switch animationKind {
    case "spinner", "dashed", "none":
      (itemLayers.first as? CAShapeLayer)?.strokeColor = cg
    case "pulse":
      if itemLayers.count >= 2 {
        (itemLayers[0] as? CAShapeLayer)?.strokeColor = cg
        (itemLayers[1] as? CAShapeLayer)?.fillColor = cg
      }
    case "dots", "bars":
      for item in itemLayers {
        item.backgroundColor = cg
      }
    default:
      break
    }
    CATransaction.commit()
  }

  @objc private func syncAnimations() {
    containerLayer.removeAllAnimations()
    for item in itemLayers { item.removeAllAnimations() }

    guard shouldAnimate() else {
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      if animationKind == "pulse", let halo = itemLayers.first {
        halo.opacity = 0.35
      } else if animationKind == "dots" || animationKind == "bars" {
        for item in itemLayers { item.opacity = 0.85 }
      }
      CATransaction.commit()
      return
    }

    let now = CACurrentMediaTime()
    switch animationKind {
    case "spinner":
      guard let arc = itemLayers.first else { return }
      let spin = CABasicAnimation(keyPath: "transform.rotation.z")
      spin.fromValue = 0
      spin.toValue = Double.pi * 2
      spin.duration = 0.85
      spin.repeatCount = .infinity
      spin.isRemovedOnCompletion = false
      arc.add(spin, forKey: "spin")

    case "dashed":
      guard let ring = itemLayers.first else { return }
      let spin = CABasicAnimation(keyPath: "transform.rotation.z")
      spin.fromValue = 0
      spin.toValue = Double.pi * 2
      spin.duration = 1.8
      spin.repeatCount = .infinity
      spin.isRemovedOnCompletion = false
      ring.add(spin, forKey: "spin")

    case "pulse":
      guard let halo = itemLayers.first else { return }
      let scale = CAKeyframeAnimation(keyPath: "transform.scale")
      scale.values = [0.6, 1.35, 1.35]
      scale.keyTimes = [0, 0.75, 1]
      scale.timingFunctions = [
        CAMediaTimingFunction(controlPoints: 0.2, 0.8, 0.2, 1),
        CAMediaTimingFunction(name: .linear),
      ]
      let opacity = CAKeyframeAnimation(keyPath: "opacity")
      opacity.values = [0.85, 0.0, 0.0]
      opacity.keyTimes = [0, 0.75, 1]
      let group = CAAnimationGroup()
      group.animations = [scale, opacity]
      group.duration = 1.4
      group.repeatCount = .infinity
      group.isRemovedOnCompletion = false
      halo.add(group, forKey: "pulse")

    case "dots":
      let lift = -max(2.0, builtSize * 0.18)
      for (index, dot) in itemLayers.enumerated() {
        let bounce = CAKeyframeAnimation(keyPath: "transform.translation.y")
        bounce.values = [0, lift, 0, 0]
        bounce.keyTimes = [0, 0.35, 0.7, 1]
        bounce.timingFunctions = [
          CAMediaTimingFunction(name: .easeInEaseOut),
          CAMediaTimingFunction(name: .easeInEaseOut),
          CAMediaTimingFunction(name: .linear),
        ]
        let opacity = CAKeyframeAnimation(keyPath: "opacity")
        opacity.values = [0.4, 1.0, 0.4, 0.4]
        opacity.keyTimes = [0, 0.35, 0.7, 1]
        let group = CAAnimationGroup()
        group.animations = [bounce, opacity]
        group.duration = 1.1
        group.repeatCount = .infinity
        group.beginTime = now + Double(index) * 0.15
        group.isRemovedOnCompletion = false
        dot.add(group, forKey: "bounce")
      }

    case "bars":
      for (index, bar) in itemLayers.enumerated() {
        let scaleY = CAKeyframeAnimation(keyPath: "transform.scale.y")
        scaleY.values = [0.35, 1.0, 0.35]
        scaleY.keyTimes = [0, 0.5, 1]
        scaleY.timingFunctions = [
          CAMediaTimingFunction(name: .easeInEaseOut),
          CAMediaTimingFunction(name: .easeInEaseOut),
        ]
        let opacity = CAKeyframeAnimation(keyPath: "opacity")
        opacity.values = [0.5, 1.0, 0.5]
        opacity.keyTimes = [0, 0.5, 1]
        let group = CAAnimationGroup()
        group.animations = [scaleY, opacity]
        group.duration = 0.95
        group.repeatCount = .infinity
        group.beginTime = now + Double(index) * 0.16
        group.isRemovedOnCompletion = false
        bar.add(group, forKey: "bars")
      }

    default:
      break
    }
  }
}
