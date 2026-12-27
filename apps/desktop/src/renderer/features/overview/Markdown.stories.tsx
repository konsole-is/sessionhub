import type { Meta, StoryObj } from '@storybook/react-vite';
import { Markdown } from './Markdown.tsx';

const flowchart = [
  '## Design overview',
  '',
  'Each payment adds a term. Every rule reads the term, never the live plan.',
  '',
  '```mermaid',
  'flowchart LR',
  '  Plan[MembershipPlan] -- copy at checkout --> Term[MembershipTerm]',
  '  Term --> Alloc[allocateMembership]',
  '  Usage[MembershipUsage per month] --> Alloc',
  '  Length[Session length today] --> Alloc',
  '  Alloc --> Price[priceMembershipBooking]',
  '  Price --> Booking[createBookingImpl]',
  '  Price --> Preview[getCheckoutSummaryImpl]',
  '  Term --> Emails[Emails and notices]',
  '```',
  '',
  'The daily limit stays a number of sessions.',
].join('\n');

const sequence = [
  'The checkout asks for the price once:',
  '',
  '```mermaid',
  'sequenceDiagram',
  '  Customer->>Checkout: Choose a time',
  '  Checkout->>Pricing: Price the booking',
  '  Pricing-->>Checkout: Covered minutes and rest',
  '  Checkout-->>Customer: Show the total',
  '```',
  '',
  'Then it charges the rest.',
].join('\n');

const meta = {
  title: 'Overview/Markdown',
  component: Markdown,
  args: { text: flowchart },
  decorators: [
    (Story) => (
      <div style={{ padding: 24 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Markdown>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Flowchart: Story = {};

export const SequenceDiagram: Story = { args: { text: sequence } };

/** A column as narrow as a review comment: the diagram shrinks to fit. */
export const NarrowColumn: Story = {
  decorators: [
    (Story) => (
      <div style={{ width: 360 }}>
        <Story />
      </div>
    ),
  ],
};

/** A diagram that does not parse stays code. */
export const InvalidDiagram: Story = {
  args: { text: flowchart.replace('Plan[MembershipPlan]', 'Plan[MembershipPlan') },
};
