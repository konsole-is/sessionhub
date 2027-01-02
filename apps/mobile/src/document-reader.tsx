import { useLayoutEffect, useRef, useState, type ComponentRef } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
} from 'react-native';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import Plus from 'lucide-react-native/icons/plus';
import Minus from 'lucide-react-native/icons/minus';
import { DocumentBody, type DocumentFile } from './document-body';
import { createStyles } from './theme';

type Props = { modal: boolean; file: DocumentFile; width: number; close: () => void };
type Point = { x: number; y: number };
type Zoom = Point & { scale: number };
type Pinch = { distance: number; start: Zoom; anchor: Point };
const limit = 3;

function fingers(event: GestureResponderEvent, origin: Point) {
  const [a, b] = event.nativeEvent.touches;
  if (!a || !b) return;
  return {
    distance: Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY),
    x: (a.pageX + b.pageX) / 2 - origin.x,
    y: (a.pageY + b.pageY) / 2 - origin.y,
  };
}

export function DocumentReader({ modal, file, width, close }: Props) {
  const { colors, ui, styles } = useStyles();
  const vertical = useRef<ComponentRef<typeof ScrollView>>(null);
  const horizontal = useRef<ComponentRef<typeof ScrollView>>(null);
  const viewport = useRef<ComponentRef<typeof View>>(null);
  const origin = useRef({ x: 0, y: 0 });
  const offset = useRef({ x: 0, y: 0 });
  const pinch = useRef<Pinch | null>(null);
  const [height, setHeight] = useState(0);
  const [zoom, setZoom] = useState<Zoom>({ scale: 1, x: 0, y: 0 });
  const { scale } = zoom;
  useLayoutEffect(() => {
    horizontal.current?.scrollTo({ x: zoom.x, animated: false });
    vertical.current?.scrollTo({ y: zoom.y, animated: false });
  }, [zoom]);

  function magnify(start: Zoom, next: number, anchor: Point, focus: Point = anchor) {
    const scale = Math.min(limit, Math.max(1, next));
    const ratio = scale / start.scale;
    setZoom({
      scale,
      x: Math.max(0, Math.min(width * (scale - 1), (start.x + anchor.x) * ratio - focus.x)),
      y: Math.max(0, (start.y + anchor.y) * ratio - focus.y),
    });
  }
  function changeZoom(next: number) {
    magnify({ ...offset.current, scale }, next, { x: width / 2, y: 0 });
  }
  function begin(event: GestureResponderEvent) {
    const anchor = fingers(event, origin.current);
    if (anchor?.distance)
      pinch.current = { anchor, start: { ...offset.current, scale }, distance: anchor.distance };
  }
  function move(event: GestureResponderEvent) {
    const focus = fingers(event, origin.current);
    const gesture = pinch.current;
    if (!focus || !gesture) return;
    const { start, distance, anchor } = gesture;
    magnify(start, (start.scale * focus.distance) / distance, anchor, focus);
  }
  function end() {
    pinch.current = null;
  }
  const capture = (event: GestureResponderEvent) => event.nativeEvent.touches.length === 2;

  return (
    <View style={styles.reader} accessibilityViewIsModal={modal} onAccessibilityEscape={close}>
      <View style={styles.toolbar}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close file"
          onPress={close}
          style={ui.iconButton}
        >
          <ChevronLeft size={24} color={colors.accent} />
        </Pressable>
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          ellipsizeMode="middle"
          style={[ui.fill, ui.title]}
        >
          {file.name}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Zoom out"
          disabled={scale <= 1}
          onPress={() => changeZoom(scale - 0.25)}
          style={ui.iconButton}
        >
          <Minus size={17} color={scale <= 1 ? colors.faint : colors.text} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Fit to width"
          onPress={() => changeZoom(1)}
          style={styles.fit}
        >
          <Text style={styles.percent}>{Math.round(scale * 100)}%</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Zoom in"
          disabled={scale >= limit}
          onPress={() => changeZoom(scale + 0.25)}
          style={ui.iconButton}
        >
          <Plus size={17} color={scale >= limit ? colors.faint : colors.text} />
        </Pressable>
      </View>
      <View
        ref={viewport}
        style={ui.fill}
        onLayout={() =>
          viewport.current?.measureInWindow((x, y) => {
            origin.current = { x, y };
          })
        }
        onStartShouldSetResponderCapture={capture}
        onMoveShouldSetResponderCapture={capture}
        onResponderGrant={begin}
        onResponderMove={move}
        onResponderRelease={end}
        onResponderTerminate={end}
        onResponderTerminationRequest={() => false}
      >
        <ScrollView
          ref={vertical}
          style={[styles.scroll, ui.fill]}
          scrollEventThrottle={16}
          onScroll={(e) => {
            offset.current.y = e.nativeEvent.contentOffset.y;
          }}
          pinchGestureEnabled={false}
          bounces={false}
        >
          <ScrollView
            horizontal
            ref={horizontal}
            style={styles.scroll}
            scrollEventThrottle={16}
            onScroll={(e) => {
              offset.current.x = e.nativeEvent.contentOffset.x;
            }}
            pinchGestureEnabled={false}
            bounces={false}
          >
            <View style={{ width: width * scale, height: height ? height * scale : undefined }}>
              <View style={{ width }} onLayout={(e) => setHeight(e.nativeEvent.layout.height)}>
                <View style={{ transformOrigin: 'top left', transform: [{ scale }] }}>
                  <DocumentBody file={file} />
                </View>
              </View>
            </View>
          </ScrollView>
        </ScrollView>
      </View>
    </View>
  );
}

const useStyles = createStyles(({ colors }) =>
  StyleSheet.create({
    reader: { flex: 1, backgroundColor: colors.ground },
    toolbar: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 4,
      minHeight: 52,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
    },
    fit: { minHeight: 44, minWidth: 48, alignItems: 'center', justifyContent: 'center' },
    percent: {
      fontSize: 13,
      fontVariant: ['tabular-nums'],
      color: colors.accent,
      fontWeight: '500',
    },
    scroll: { ...Platform.select({ web: { touchAction: 'pan-x pan-y' } }), flexGrow: 1 },
  }),
);
