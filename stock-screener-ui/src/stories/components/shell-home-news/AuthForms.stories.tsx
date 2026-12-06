import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack } from "@/ui";
import { LoginForm, RegisterForm } from "@/components/auth/LoginForm";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "../app/StoryFrame";
import { StoryAuth, TRADER_USER, noop } from "./fixtures";

const meta: Meta = {
  title: "ShellHomeNews/Auth/AuthForms",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "LoginForm and RegisterForm from LoginForm.tsx, rendered under a static AuthContext " +
          "value (the same context boundary the components consume in the app). The auth stubs " +
          "resolve without any network call, so submitting a story form can never reach " +
          "/api/auth/* — submit, validation and error-mapping behaviour is pinned by " +
          "LoginForm.test.tsx. The specimens cover the render states: idle with the switch-form " +
          "footer, a plain auth error, the sanitized parser-error guidance, the disabled loading " +
          "submit, and registration's auth-owned error slot. AuthProvider itself is provider-only " +
          "and not staged (see ShellHomeNews/Coverage Notes).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const LoginFormIdle: Story = {
  name: "LoginForm — idle with register switch",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="LoginForm"
          detail="Email and password with the create-account footer"
          meta="idle"
          testId="story-login-idle-frame"
        >
          <Specimen label="Sign in" detail="The footer button clears any auth error before switching forms.">
            <StoryAuth user={null}>
              <LoginForm onSwitchToRegister={noop} />
            </StoryAuth>
          </Specimen>
        </DemoPanel>
      </DemoStack>
    )),
};

export const LoginFormErrors: Story = {
  name: "LoginForm — auth error and sanitized parser error",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="LoginForm · errors"
          detail="Auth-owned errors render in the alert slot above the fields"
          meta="error slot"
          testId="story-login-error-frame"
        >
          <Stack gap="md">
            <Specimen label="Invalid credentials" detail="The provider error is shown verbatim.">
              <StoryAuth user={null} error="Invalid credentials">
                <LoginForm />
              </StoryAuth>
            </Specimen>
            <Specimen label="Parser error, sanitized" detail="Raw JSON parser text never reaches the form; retry guidance replaces it.">
              <StoryAuth user={null} error="Unexpected end of JSON input">
                <LoginForm />
              </StoryAuth>
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

export const LoginFormLoading: Story = {
  name: "LoginForm — loading submit",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="LoginForm · loading"
          detail="The submit button disables while the auth call is in flight"
          meta="loading"
          testId="story-login-loading-frame"
        >
          <Specimen label="Submitting" detail="Fields stay editable; only the submit affordance locks.">
            <StoryAuth user={null} loading>
              <LoginForm />
            </StoryAuth>
          </Specimen>
        </DemoPanel>
      </DemoStack>
    )),
};

export const RegisterFormIdle: Story = {
  name: "RegisterForm — idle with login switch",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="RegisterForm"
          detail="Email, optional display name, password and confirmation"
          meta="idle"
          testId="story-register-idle-frame"
        >
          <Specimen label="Create account" detail="Password-match and length validation run before any auth call, so they are safe to try here.">
            <StoryAuth user={null}>
              <RegisterForm onSwitchToLogin={noop} />
            </StoryAuth>
          </Specimen>
        </DemoPanel>
      </DemoStack>
    )),
};

export const RegisterFormError: Story = {
  name: "RegisterForm — auth error",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="RegisterForm · error"
          detail="The auth-owned error shares the alert slot with local validation errors"
          meta="error slot"
          testId="story-register-error-frame"
        >
          <Specimen label="Email already exists" detail="Local validation errors take precedence over the auth error when both exist.">
            <StoryAuth user={TRADER_USER} error="Email already exists">
              <RegisterForm onSwitchToLogin={noop} />
            </StoryAuth>
          </Specimen>
        </DemoPanel>
      </DemoStack>
    )),
};
