import { useQueries, type QueryClient } from '@tanstack/react-query';
import type { Theme } from '@sessionhub/protocol/themes';
import { request } from '../../api/bridge.ts';
import lights from './drawings/lights.svg?raw';
import matrixMessages from './drawings/matrix-messages.svg?raw';
import matrixPills from './drawings/matrix-pills.svg?raw';
import matrixRain from './drawings/matrix-rain.svg?raw';
import ocean from './drawings/ocean.svg?raw';
import octopus from './drawings/octopus.svg?raw';
import reef from './drawings/reef.svg?raw';
import santa from './drawings/santa.svg?raw';
import snow from './drawings/snow.svg?raw';
import waves from './drawings/waves.svg?raw';

/** The SVG text of each drawing of the built-in themes, by its name in `Scene.drawing`. */
export const builtInDrawings: Record<string, string> = {
  lights,
  'matrix-messages': matrixMessages,
  'matrix-pills': matrixPills,
  'matrix-rain': matrixRain,
  ocean,
  octopus,
  reef,
  santa,
  snow,
  waves,
};

const DRAWING = 'theme-drawing';

type Found = readonly [name: string, svg: string | null];

/** The SVG text of each drawing that the daemon holds for the theme. One that is gone is left out. */
export function useDrawings({ scenes = [] }: Theme): Record<string, string> {
  const names = [...new Set(scenes.map(({ drawing }) => drawing))].filter(
    (name) => !Object.hasOwn(builtInDrawings, name),
  );
  return useQueries({
    queries: names.map((name) => ({
      queryKey: [DRAWING, name],
      queryFn: async (): Promise<Found> => [name, (await request('theme.drawing', { name })).svg],
      // The name stands for the content, so only a drawing that was gone can change.
      staleTime: ({ state }: { state: { data?: Found } }) => (state.data?.[1] ? Infinity : 0),
    })),
    combine: onlyFound,
  });
}

/** Asks the daemon again. A look to try can bring a drawing that was gone, and take it away again. */
export const reloadDrawings = (client: QueryClient) =>
  client.invalidateQueries({ queryKey: [DRAWING] });

const onlyFound = (results: Array<{ data?: Found }>) =>
  Object.fromEntries(
    results.flatMap(({ data }) => (data?.[1] ? [[data[0], data[1]] as const] : [])),
  );
