import { useAtomValue } from "@effect/atom-react";
import type { WorkingIndicatorAnimation } from "@t3tools/contracts/settings";
import { useEffect } from "react";
import { Animated, Easing, useAnimatedValue, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { useResolveClassNames } from "uniwind";

import { useAppActive, useReduceMotionEnabled } from "../../lib/appState";
import { workingIndicatorAnimationAtom } from "../../state/preferences";
import { SymbolView } from "./AppSymbol";

const STAGGER_PHASES = [0, 1 / 3, 2 / 3] as const;

function useNativeLoop(active: boolean, durationMs: number): Animated.Value {
  const progress = useAnimatedValue(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives native Animated.loop lifecycle
  useEffect(() => {
    if (!active) {
      progress.stopAnimation();
      progress.setValue(0);
      return;
    }
    progress.setValue(0);
    const loop = Animated.loop(
      Animated.timing(progress, {
        toValue: 1,
        duration: durationMs,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => {
      loop.stop();
    };
  }, [active, durationMs, progress]);

  return progress;
}

function SpinningArc(props: {
  readonly active: boolean;
  readonly color: string;
  readonly size: number;
}) {
  const progress = useNativeLoop(props.active, 850);
  const rotate = progress.interpolate({
    inputRange: [0, 1],
    outputRange: ["0deg", "360deg"],
  });
  const strokeWidth = 2.4;
  const radius = 9;
  const circumference = 2 * Math.PI * radius;

  return (
    <Animated.View
      style={{
        width: props.size,
        height: props.size,
        alignItems: "center",
        justifyContent: "center",
        transform: [{ rotate }],
      }}
    >
      <Svg width={props.size} height={props.size} viewBox="0 0 24 24" fill="none">
        <Circle
          cx={12}
          cy={12}
          r={radius}
          stroke={props.color}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={`${circumference * 0.72} ${circumference}`}
        />
      </Svg>
    </Animated.View>
  );
}

function SpinningDashed(props: {
  readonly active: boolean;
  readonly size: number;
  readonly tintColorClassName: string;
}) {
  const progress = useNativeLoop(props.active, 1800);
  const rotate = progress.interpolate({
    inputRange: [0, 1],
    outputRange: ["0deg", "360deg"],
  });

  return (
    <Animated.View
      style={{
        width: props.size,
        height: props.size,
        alignItems: "center",
        justifyContent: "center",
        transform: [{ rotate }],
      }}
    >
      <SymbolView
        name="circle.dashed"
        size={props.size}
        tintColorClassName={props.tintColorClassName}
        type="monochrome"
        weight="semibold"
      />
    </Animated.View>
  );
}

function PulsingDot(props: {
  readonly active: boolean;
  readonly color: string;
  readonly size: number;
}) {
  const progress = useNativeLoop(props.active, 1400);
  const ringScale = progress.interpolate({
    inputRange: [0, 0.25, 0.5, 0.75, 1],
    outputRange: [0.55, 0.94, 1.12, 1.2, 1.2],
  });
  const ringOpacity = progress.interpolate({
    inputRange: [0, 0.25, 0.5, 0.75, 1],
    outputRange: [0.85, 0.55, 0.22, 0, 0],
  });
  const dotSize = Math.max(4, Math.round(props.size * 0.42));

  return (
    <View
      style={{
        width: props.size,
        height: props.size,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Animated.View
        style={{
          position: "absolute",
          width: props.size,
          height: props.size,
          borderRadius: props.size / 2,
          borderWidth: 1.5,
          borderColor: props.color,
          opacity: props.active ? ringOpacity : 0.35,
          transform: [{ scale: props.active ? ringScale : 0.95 }],
        }}
      />
      <View
        style={{
          width: dotSize,
          height: dotSize,
          borderRadius: dotSize / 2,
          backgroundColor: props.color,
        }}
      />
    </View>
  );
}

function sampledPulseRanges(phase: number, window: number) {
  const steps = 6;
  const inputs: number[] = [];
  const weights: number[] = [];
  if (phase > 0) {
    inputs.push(0);
    weights.push(0);
  }
  for (let i = 0; i <= steps; i++) {
    const t = Math.min(0.995, phase + (window * i) / steps);
    if (inputs.length === 0 || t > inputs[inputs.length - 1]!) {
      inputs.push(t);
      weights.push(Math.sin((i / steps) * Math.PI));
    }
  }
  if (inputs[inputs.length - 1]! < 1) {
    inputs.push(1);
    weights.push(0);
  }
  return { inputs, weights };
}

function BouncingDots(props: {
  readonly active: boolean;
  readonly color: string;
  readonly size: number;
}) {
  const progress = useNativeLoop(props.active, 1100);
  const dotSize = Math.max(2.5, props.size * 0.24);
  const gap = Math.max(1.5, props.size * 0.11);

  return (
    <View
      style={{
        width: props.size,
        height: props.size,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap,
      }}
    >
      {STAGGER_PHASES.map((phase) => {
        const { inputs, weights } = sampledPulseRanges(phase * 0.45, 0.55);
        const translateY = progress.interpolate({
          inputRange: inputs,
          outputRange: weights.map((w) => -2.5 * w),
        });
        const opacity = progress.interpolate({
          inputRange: inputs,
          outputRange: weights.map((w) => 0.4 + 0.6 * w),
        });
        return (
          <Animated.View
            key={phase}
            style={{
              width: dotSize,
              height: dotSize,
              borderRadius: dotSize / 2,
              backgroundColor: props.color,
              opacity: props.active ? opacity : 0.85,
              transform: [{ translateY: props.active ? translateY : 0 }],
            }}
          />
        );
      })}
    </View>
  );
}

function EqualizerBars(props: {
  readonly active: boolean;
  readonly color: string;
  readonly size: number;
}) {
  const progress = useNativeLoop(props.active, 950);
  const barWidth = Math.max(2, props.size * 0.18);
  const barHeight = Math.max(8, props.size * 0.78);
  const gap = Math.max(1.5, props.size * 0.12);

  return (
    <View
      style={{
        width: props.size,
        height: props.size,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap,
      }}
    >
      {STAGGER_PHASES.map((phase) => {
        const { inputs, weights } = sampledPulseRanges(phase * 0.45, 0.55);
        const scaleY = progress.interpolate({
          inputRange: inputs,
          outputRange: weights.map((w) => 0.35 + 0.65 * w),
        });
        const opacity = progress.interpolate({
          inputRange: inputs,
          outputRange: weights.map((w) => 0.5 + 0.5 * w),
        });
        return (
          <Animated.View
            key={phase}
            style={{
              width: barWidth,
              height: barHeight,
              borderRadius: barWidth / 2,
              backgroundColor: props.color,
              opacity: props.active ? opacity : 0.85,
              transform: [{ scaleY: props.active ? scaleY : 0.75 }],
            }}
          />
        );
      })}
    </View>
  );
}

export function WorkingIndicatorIcon(props: {
  readonly animation?: WorkingIndicatorAnimation;
  readonly size: number;
  readonly colorClassName: string;
  readonly tintColorClassName: string;
}) {
  const configured = useAtomValue(workingIndicatorAnimationAtom);
  const animation = props.animation ?? configured;
  const appActive = useAppActive();
  const reduceMotion = useReduceMotionEnabled();
  const active = appActive && !reduceMotion && animation !== "none";
  const resolved = useResolveClassNames(props.colorClassName);
  const color = typeof resolved.color === "string" ? resolved.color : "#0284c7";

  switch (animation) {
    case "spinner":
      return <SpinningArc active={active} color={color} size={props.size} />;
    case "dashed":
      return (
        <SpinningDashed
          active={active}
          size={props.size}
          tintColorClassName={props.tintColorClassName}
        />
      );
    case "pulse":
      return <PulsingDot active={active} color={color} size={props.size} />;
    case "dots":
      return <BouncingDots active={active} color={color} size={props.size} />;
    case "bars":
      return <EqualizerBars active={active} color={color} size={props.size} />;
    case "none":
      return (
        <SymbolView
          name="circle.dashed"
          size={props.size}
          tintColorClassName={props.tintColorClassName}
          type="monochrome"
          weight="semibold"
        />
      );
  }
}
