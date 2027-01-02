import { useEffect, useState } from 'react';
import { AccessibilityInfo, StyleSheet, Text, View } from 'react-native';
import { createStyles } from './theme';

const barCount = 48;
const sampleMs = 50;
const levels = [
  0.06, 0.18, 0.43, 0.72, 0.64, 0.31, 0.18, 0.26, 0.52, 0.89, 0.96, 0.76, 0.49, 0.28, 0.11, 0.02,
  0.05, 0.18, 0.46, 0.68, 0.57, 0.39, 0.14, 0.04, 0.03, 0.11, 0.33, 0.67, 0.82, 0.69, 0.5, 0.63,
  0.44, 0.24, 0.12, 0.03, 0.16, 0.4, 0.74, 0.62, 0.35, 0.46, 0.29, 0.1, 0.06, 0.01, 0.03, 0.02,
];

export function VoicePreview() {
  const { colors, ui, styles } = useStyles();
  const [reducedMotion, setReducedMotion] = useState<boolean>();
  const [startedAt] = useState(Date.now);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReducedMotion);
    const subscription = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      setReducedMotion,
    );
    return () => subscription?.remove();
  }, []);

  useEffect(() => {
    if (reducedMotion === undefined) return;
    const timer = setInterval(
      () => setElapsed(Date.now() - startedAt),
      reducedMotion ? 1000 : sampleMs,
    );
    return () => clearInterval(timer);
  }, [reducedMotion, startedAt]);

  const seconds = Math.floor(elapsed / 1000);
  const end = reducedMotion ? barCount : Math.floor(elapsed / sampleMs);
  return (
    <View style={[ui.fill, ui.row, styles.meter]}>
      <View
        style={styles.wave}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {Array.from({ length: barCount }, (_, position) => {
          const index = end - barCount + position;
          const level = index < 0 ? 0 : (levels[index % levels.length] ?? 0);
          return (
            <View
              key={position}
              style={[
                styles.bar,
                {
                  height: Math.max(2, Math.round(level * 16)),
                  backgroundColor: level > 0.07 ? colors.recording : colors.faint,
                },
              ]}
            />
          );
        })}
      </View>
      <Text style={[ui.detail, styles.clock]}>
        {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
      </Text>
    </View>
  );
}

const useStyles = createStyles(() =>
  StyleSheet.create({
    meter: { minHeight: 44 },
    wave: {
      flex: 1,
      minWidth: 0,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-end',
      gap: 2,
      overflow: 'hidden',
      height: 16,
    },
    bar: { flexShrink: 0, width: 3, borderRadius: 1 },
    clock: { fontVariant: ['tabular-nums'] },
  }),
);
