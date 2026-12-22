import type { Briefing, BriefingPoints, BriefingText } from '@sessionhub/protocol';
import type { z } from 'zod';
import type { toolSchemas } from '../agents/tool-schemas.ts';

type BriefingArgs = NonNullable<z.infer<typeof toolSchemas.report_status>['briefing']>;
type TextArgs = BriefingArgs['background'];
type PointsArgs = BriefingArgs['consequences'];

function text(section: TextArgs): BriefingText {
  return { text: section.text, sources: section.sources };
}

/** A point keeps its lines only when it names both the file and the last line. */
function points(section: PointsArgs): BriefingPoints {
  return {
    points: section.points.map((point) =>
      point.path !== undefined && point.line !== undefined
        ? {
            text: point.text,
            lines: {
              path: point.path,
              ...(point.from_line !== undefined && point.from_line < point.line
                ? { fromLine: point.from_line }
                : {}),
              line: point.line,
            },
          }
        : { text: point.text },
    ),
    sources: section.sources,
  };
}

/** The briefing of report_status, in the shape that the store keeps and the Overview shows. */
export function toBriefing(args: BriefingArgs): Briefing {
  return {
    background: text(args.background),
    biggerPicture: text(args.bigger_picture),
    intent: text(args.intent),
    howItWorks: text(args.how_it_works),
    consequences: points(args.consequences),
    openQuestions: points(args.open_questions),
  };
}

function pointsArgs(section: BriefingPoints): PointsArgs {
  return {
    points: section.points.map(({ text, lines }) => ({
      text,
      ...(lines
        ? {
            path: lines.path,
            ...(lines.fromLine !== undefined ? { from_line: lines.fromLine } : {}),
            line: lines.line,
          }
        : {}),
    })),
    sources: section.sources,
  };
}

/** The stored `briefing`, in the shape that report_status takes. */
export function toBriefingArgs(briefing: Briefing): BriefingArgs {
  return {
    background: briefing.background,
    bigger_picture: briefing.biggerPicture,
    intent: briefing.intent,
    how_it_works: briefing.howItWorks,
    consequences: pointsArgs(briefing.consequences),
    open_questions: pointsArgs(briefing.openQuestions),
  };
}
