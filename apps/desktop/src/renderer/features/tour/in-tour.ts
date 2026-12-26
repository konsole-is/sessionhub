import { createContext } from 'react';

/** True for the app under a tour, where the user cannot come back from a tab that a control opens. */
export const InTour = createContext(false);
