import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Stack, Text } from "@/ui";
import { OrderTicket } from "@/components/options/workspace/order/OrderTicket";
import type { PaperOrderRequest } from "@/components/options-paper/optionOrder.spec";
import { solidStory } from "@/stories/solidStory";
import {
  bearPutLegs,
  WS_RIGHT_W,
  ironCondorLegs,
  NARROW,
  ORDER_QUOTES,
  Specimen,
  workspaceStore,
} from "./workspaceStoryFixtures";

const meta: Meta = {
  title: "App/Options/Workspace/OrderTicket",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Paper order ticket over canonical workspace legs. Estimates use the selected quote (LTP by default), " +
          "0.05 tick slippage, ₹30 brokerage per leg and 0.15% STT on sold premium; quotes are ₹/unit × 75 lot. " +
          "Submit only calls a local spy — no order endpoint or real funds.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function Ticket(props: { legs: ReturnType<typeof bearPutLegs>; name: string }) {
  const [submitted, setSubmitted] = createSignal("no order submitted");
  const onSubmit = (request: PaperOrderRequest) => {
    setSubmitted(`${request.legs.length} legs · ${request.legs.map((leg) => leg.lots).join("/")} lots`);
  };
  return (
    <Stack gap="xs">
      <OrderTicket
        store={workspaceStore({ legs: props.legs, name: props.name })}
        quotes={ORDER_QUOTES}
        tickSize={0.05}
        onSubmit={onSubmit}
        className="min-h-[300px]"
      />
      <Text size="xs" c="muted" className="font-mono tabular-nums">{`spy: ${submitted()}`}</Text>
    </Stack>
  );
}

export const BearPutSpread: Story = {
  name: "Order · bear put spread (right rail 440)",
  parameters: {
    docs: { description: { story: "One-lot spread; net debit ≈ ₹7,200 plus estimated charges at LTP, no margin warning." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={WS_RIGHT_W} height={460}>
        <Ticket legs={bearPutLegs()} name="Bear put spread" />
      </Specimen>
    )),
};

export const IronCondorNarrow: Story = {
  name: "Order · iron condor 390",
  parameters: {
    docs: { description: { story: "Four-leg condor at 390px; short legs raise the not-defined-risk margin note." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={NARROW} height={540}>
        <Ticket legs={ironCondorLegs()} name="Iron condor" />
      </Specimen>
    )),
};

export const EmptyTicket: Story = {
  name: "Order · no legs",
  parameters: {
    docs: { description: { story: "No basket: submit is disabled and the panel shows the shared empty slot." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={WS_RIGHT_W} height={260}>
        <OrderTicket store={workspaceStore({ legs: [], name: "Custom" })} onSubmit={() => undefined} />
      </Specimen>
    )),
};
