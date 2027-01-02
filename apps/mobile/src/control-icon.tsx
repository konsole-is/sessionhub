import { StyleSheet, View } from 'react-native';
import type { GitItem } from './git-items';
import { Circle, Path, Rect, Svg } from './svg';
import { createStyles, type Colors } from './theme';

export function ProjectIcon({ size, color }: { size: number; color: string }) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke={color}
      strokeWidth={1.5}
      aria-hidden
    >
      <Rect x={2.5} y={2.5} width={4.5} height={4.5} rx={1} />
      <Rect x={9} y={2.5} width={4.5} height={4.5} rx={1} />
      <Rect x={2.5} y={9} width={4.5} height={4.5} rx={1} />
      <Rect x={9} y={9} width={4.5} height={4.5} rx={1} />
    </Svg>
  );
}

export function ProjectMark() {
  const { colors, styles } = useStyles();
  return (
    <View style={styles.projectMark}>
      <ProjectIcon size={12} color={colors.accent} />
    </View>
  );
}

export function ControlIcon({
  name,
  active = false,
}: {
  name: 'mic' | 'sidebar';
  active?: boolean;
}) {
  const { colors } = useStyles();
  const mic = name === 'mic';
  const size = mic ? 21 : 23;
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke={mic && active ? colors.text : colors.icon}
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {mic ? (
        <>
          <Rect x={5.5} y={2} width={5} height={8} rx={2.5} />
          <Path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2" />
        </>
      ) : (
        <>
          <Rect x={2.5} y={3} width={11} height={10} rx={1.5} />
          {active ? <Path d="M7 3H3v10h4z" fill={colors.icon} /> : <Path d="M7 3v10" />}
        </>
      )}
    </Svg>
  );
}

export function Disclosure({ open }: { open: boolean }) {
  const { colors } = useStyles();
  return (
    <Svg
      width={11}
      height={11}
      viewBox="0 0 16 16"
      fill="none"
      stroke={colors.muted}
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <Path d={open ? 'M4 6l4 4 4-4' : 'M6 3.5l4.5 4.5L6 12.5'} />
    </Svg>
  );
}

export function GitMark({ pull, color }: { pull: boolean; color: string }) {
  return (
    <Svg
      width={15}
      height={15}
      viewBox="0 0 16 16"
      fill="none"
      stroke={color}
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {pull ? (
        <>
          <Circle cx={4.5} cy={3.5} r={1.5} />
          <Circle cx={4.5} cy={12.5} r={1.5} />
          <Circle cx={11.5} cy={12.5} r={1.5} />
          <Path d="M4.5 5v6M11.5 11V7a2 2 0 0 0-2-2H7.5M9 3.5 7.5 5 9 6.5" />
        </>
      ) : (
        <>
          <Circle cx={8} cy={8} r={5.5} />
          <Circle cx={8} cy={8} r={1} fill={color} />
        </>
      )}
    </Svg>
  );
}

export function gitColor(status: GitItem['status'], colors: Colors) {
  if (status === 'Merged') return colors.private;
  if (status === 'Closed') return colors.muted;
  return status === 'Draft' ? colors.icon : colors.success;
}

const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    projectMark: {
      width: 22,
      height: 22,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 4,
      backgroundColor: colors.ground,
      borderColor: colors.line,
      borderWidth: 1,
    },
  }),
);
