import { Pressable, StyleSheet, Text, View } from 'react-native';
import { questionOptions, type Choice, type SampleSession } from './sessions';
import { createStyles } from './theme';

type Props = {
  session: SampleSession;
  onChoose: (choice: Choice) => void;
  inCard?: boolean;
  disabled?: boolean;
};

export function QuestionOptions({ session, onChoose, inCard, disabled = false }: Props) {
  const { ui, styles } = useStyles();
  const options = questionOptions(session);
  if (!options.some((label) => label.trim())) return null;

  return (
    <View style={[styles.options, inCard ? styles.inCard : styles.inline]}>
      {options.map(
        (label, option) =>
          label.trim() && (
            <Pressable
              key={option}
              accessibilityRole="button"
              accessibilityHint={`Answer “${session.title}”`}
              accessibilityState={{ disabled }}
              disabled={disabled}
              onPress={() =>
                onChoose({ sessionId: session.id, questionId: session.questionId, option })
              }
              style={({ pressed }) => [styles.target, (pressed || disabled) && ui.pressed]}
            >
              <View style={[styles.button, option === 0 && styles.primary]}>
                <Text style={[ui.label, styles.label, option === 0 && styles.primaryLabel]}>
                  {label}
                </Text>
              </View>
            </Pressable>
          ),
      )}
    </View>
  );
}

const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    options: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 6 },
    inCard: { paddingHorizontal: 12, paddingBottom: 3 },
    inline: { marginVertical: -6 },
    target: { minHeight: 44, minWidth: 44, maxWidth: '100%', justifyContent: 'center' },
    button: {
      minHeight: 28,
      justifyContent: 'center',
      paddingVertical: 5,
      paddingHorizontal: 9,
      borderRadius: 6,
      backgroundColor: colors.raised,
      borderWidth: 1,
      borderColor: colors.line,
    },
    primary: { backgroundColor: colors.accent + '18', borderColor: colors.accent + '50' },
    label: { fontSize: 12, lineHeight: 16, fontWeight: '500', textAlign: 'center' },
    primaryLabel: { color: colors.accent },
  }),
);
