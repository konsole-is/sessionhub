import { memo, type ReactNode } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { marked, type MarkedToken, type Token } from 'marked';
import { createStyles } from './theme';

function inline(tokens: Token[], styles: ReturnType<typeof useStyles>['styles']): ReactNode {
  return tokens.map((item, index) => {
    const token = item as MarkedToken;
    switch (token.type) {
      case 'strong':
        return (
          <Text key={index} style={styles.bold}>
            {inline(token.tokens, styles)}
          </Text>
        );
      case 'em':
        return (
          <Text key={index} style={styles.em}>
            {inline(token.tokens, styles)}
          </Text>
        );
      case 'del':
        return (
          <Text key={index} style={styles.strike}>
            {inline(token.tokens, styles)}
          </Text>
        );
      case 'codespan':
        return (
          <Text key={index} style={styles.mono}>
            {token.text}
          </Text>
        );
      case 'link':
        return (
          <Text key={index}>
            {inline(token.tokens, styles)}
            {token.text !== token.href && ' (' + token.href + ')'}
          </Text>
        );
      case 'image':
        return token.text || token.raw;
      case 'br':
        return '\n';
      case 'escape':
      case 'text':
        return token.text;
      default:
        return token.raw;
    }
  });
}

function blocks(tokens: Token[], appearance: ReturnType<typeof useStyles>): ReactNode {
  const { ui, styles } = appearance;
  return tokens.map((item, index) => {
    const token = item as MarkedToken;
    switch (token.type) {
      case 'space':
      case 'def':
        return null;
      case 'hr':
        return <View key={index} style={ui.divider} />;
      case 'heading':
        return (
          <Text
            key={index}
            accessibilityRole="header"
            selectable
            style={[styles.heading, token.depth === 1 && styles.title]}
          >
            {inline(token.tokens, styles)}
          </Text>
        );
      case 'paragraph':
      case 'text':
        return (
          <Text key={index} style={styles.body} selectable>
            {token.tokens ? inline(token.tokens, styles) : token.text}
          </Text>
        );
      case 'list':
        return (
          <View key={index} style={styles.list}>
            {token.items.map((row, i) => (
              <View key={i} style={styles.row}>
                <Text style={[styles.body, styles.marker]}>
                  {row.task
                    ? row.checked
                      ? '☑'
                      : '☐'
                    : token.ordered
                      ? Number(token.start) + i + '.'
                      : '•'}
                </Text>
                <View style={styles.item}>{blocks(row.tokens, appearance)}</View>
              </View>
            ))}
          </View>
        );
      case 'blockquote':
        return (
          <View key={index} style={styles.quote}>
            {blocks(token.tokens, appearance)}
          </View>
        );
      default:
        return (
          <Text key={index} selectable style={[styles.body, styles.mono, styles.code]}>
            {token.type === 'code' ? token.text : token.raw.trimEnd()}
          </Text>
        );
    }
  });
}

export type DocumentFile = { name: string; body: string };

export const DocumentBody = memo(function DocumentBody({ file }: { file: DocumentFile }) {
  const appearance = useStyles();
  const { styles } = appearance;
  return (
    <View style={styles.page}>
      {/\.(md|markdown)$/i.test(file.name) ? (
        blocks(marked.lexer(file.body), appearance)
      ) : (
        <Text selectable style={styles.body}>
          {file.body}
        </Text>
      )}
    </View>
  );
});

const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    page: {
      alignSelf: 'center',
      width: '100%',
      maxWidth: 720,
      paddingHorizontal: 22,
      paddingTop: 20,
      paddingBottom: 48,
      gap: 14,
    },
    body: { fontSize: 16, lineHeight: 25, color: colors.text },
    heading: {
      fontSize: 19,
      lineHeight: 26,
      fontWeight: '600',
      color: colors.text,
      marginTop: 8,
      letterSpacing: -0.25,
    },
    title: { fontSize: 25, lineHeight: 32, fontWeight: '700', letterSpacing: -0.55 },
    list: { gap: 10 },
    row: { flexDirection: 'row', gap: 10 },
    marker: { color: colors.muted, minWidth: 12, textAlign: 'center' },
    item: { flex: 1, gap: 8 },
    quote: { borderLeftWidth: 2, borderLeftColor: colors.icon, paddingLeft: 14, gap: 10 },
    mono: {
      fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
      fontSize: 14,
      color: colors.accent,
    },
    code: { backgroundColor: colors.panel, padding: 12, lineHeight: 21 },
    bold: { fontWeight: '700' },
    em: { fontStyle: 'italic' },
    strike: { textDecorationLine: 'line-through' },
  }),
);
