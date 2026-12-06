import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Text, UIProvider } from "@/ui";
import { ExpirySelect, type ExpiryPickerModel, type ExpiryState } from "@/components/window/panels/expiryPicker";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const meta: Meta = {
  title: "App/Window/ExpiryPicker",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The shared expiry control from src/components/window/panels/expiryPicker.tsx (ExpirySelect): " +
          "a native select plus loading / error-with-retry / empty presentation shared by the chain, " +
          "analytics and positioning windows. The model here is hand-built from signals — the real " +
          "useExpiryPicker hook fetches the expiry listing per symbol, so it is not mounted in a story; " +
          "this stages exactly the props the windows pass it, with the callers' testid set preserved.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const DATES = ["2026-12-31", "2027-01-07", "2027-01-28"];

function modelStory(initialState: ExpiryState, initialExpiry: string, ids: string) {
  return solidStory(() => {
    const [state, setState] = createSignal<ExpiryState>(initialState);
    const [expiry, setExpiry] = createSignal(initialExpiry);
    const [error] = createSignal<unknown>(new Error("expiry service unreachable"));
    const model: ExpiryPickerModel = {
      expiry,
      setExpiry,
      expiries: () => (state() === "ready" ? DATES : []),
      state,
      error: () => (state() === "error" ? error() : null),
      retry: () => {
        setState("ready");
        if (!expiry()) setExpiry(DATES[0]);
      },
    };
    return (
      <UIProvider forceColorScheme="dark">
        <DemoStack width={640}>
          <DemoPanel title="Expiry" testId={`story-expiry-${ids}-frame`}>
            <ExpirySelect
              model={model}
              ariaLabel="Expiry"
              controlTestId={`story-expiry-${ids}-control`}
              pickerTestId={`story-expiry-${ids}-picker`}
              loadingTestId={`story-expiry-${ids}-loading`}
              errorTestId={`story-expiry-${ids}-error`}
              emptyTestId={`story-expiry-${ids}-empty`}
            />
            <Text size="xs" c="dimmed" data-testid={`story-expiry-${ids}-value`}>
              Expiry: {expiry() || "—"} · state: {state()}
            </Text>
          </DemoPanel>
        </DemoStack>
      </UIProvider>
    );
  });
}

export const Ready: Story = {
  name: "ExpirySelect · ready",
  parameters: {
    docs: {
      description: {
        story:
          "Loaded listing: ISO dates render as compact '31 Dec 26' labels (the ISO value stays the " +
          "option value), the nearest expiry is preselected, and picking another updates the readout.",
      },
    },
  },
  render: () => modelStory("ready", DATES[0], "ready"),
};

export const Loading: Story = {
  name: "ExpirySelect · loading",
  parameters: {
    docs: {
      description: { story: "While the listing flight is open the select is disabled with the loading caption." },
    },
  },
  render: () => modelStory("loading", "", "loading"),
};

export const ErrorState: Story = {
  name: "ExpirySelect · error",
  parameters: {
    docs: {
      description: {
        story:
          "A failed listing shows the alert row with the error message and a Retry button; retrying " +
          "settles the stub model into the ready state.",
      },
    },
  },
  render: () => modelStory("error", "", "error"),
};

export const Empty: Story = {
  name: "ExpirySelect · empty",
  parameters: {
    docs: {
      description: { story: "A ready-but-empty listing says so plainly instead of an empty dropdown." },
    },
  },
  // Ready state whose model reports no dates: simulated by the loading-free empty listing below.
  render: () =>
    solidStory(() => {
      const [expiry, setExpiry] = createSignal("");
      const model: ExpiryPickerModel = {
        expiry,
        setExpiry,
        expiries: () => [],
        state: () => "ready",
        error: () => null,
        retry: () => undefined,
      };
      return (
        <UIProvider forceColorScheme="dark">
          <DemoStack width={640}>
            <DemoPanel title="Expiry · empty" testId="story-expiry-empty-frame">
              <ExpirySelect
                model={model}
                ariaLabel="Expiry"
                controlTestId="story-expiry-empty-control"
                pickerTestId="story-expiry-empty-picker"
                loadingTestId="story-expiry-empty-loading"
                errorTestId="story-expiry-empty-error"
                emptyTestId="story-expiry-empty-empty"
              />
            </DemoPanel>
          </DemoStack>
        </UIProvider>
      );
    }),
};
