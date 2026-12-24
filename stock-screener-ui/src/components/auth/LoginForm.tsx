import { Show, createSignal, type JSX } from "solid-js";
import { useAuth } from "./AuthProvider";
import { createRetryCountdown } from "@/hooks/useRetryCountdown";
import { RateLimitNotice } from "@/components/common/RateLimitNotice";
import {
  Alert,
  Button,
  Center,
  Group,
  Paper,
  PasswordInput,
  Stack,
  Text,
  TextInput,
  Title,
} from "@/ui";

interface LoginFormProps {
  onSuccess?: () => void;
  onSwitchToRegister?: () => void;
}

interface RegisterFormProps {
  onSuccess?: () => void;
  onSwitchToLogin?: () => void;
}

function AuthHeader(props: { title: string }) {
  return (
    <Title order={1} size="lg" data-testid="auth-header">
      {props.title}
    </Title>
  );
}

/**
 * A dead API behind the proxy makes `Response.json()` throw its raw parser
 * text ("Unexpected end of JSON input", "Failed to execute 'json' …"); that
 * must never reach the form — show the retry guidance instead.
 */
function displayAuthError(message: string): string {
  if (/Unexpected end of JSON input|Failed to execute 'json'|not valid JSON/.test(message)) {
    return "The server could not be reached or returned an unexpected response. Please try again.";
  }
  return message;
}

function AuthError(props: { message: string }) {
  return (
    <Alert color="error" data-testid="auth-error">
      {displayAuthError(props.message)}
    </Alert>
  );
}

function AuthFooter(props: {
  prompt: string;
  actionLabel: string;
  onAction: () => void;
  footerTestId: string;
  linkTestId: string;
}) {
  return (
    <Group gap="xs" data-testid={props.footerTestId}>
      <Text size="sm" c="dimmed">
        {props.prompt}
      </Text>
      <Button variant="subtle" size="xs" onClick={props.onAction} data-testid={props.linkTestId}>
        {props.actionLabel}
      </Button>
    </Group>
  );
}

/** One centred auth surface shared by the login and register forms. */
function AuthShell(props: {
  containerTestId: string;
  formTestId: string;
  onSubmit: (event: SubmitEvent) => void;
  children: JSX.Element;
}) {
  return (
    <Center className="min-h-dvh p-4" data-testid={props.containerTestId}>
      <Paper
        component="form"
        onSubmit={props.onSubmit}
        p="lg"
        radius="md"
        w="100%"
        maw={400}
        className="border border-fin-border"
        data-testid={props.formTestId}
      >
        <Stack gap="md">{props.children}</Stack>
      </Paper>
    </Center>
  );
}

export function LoginForm(props: LoginFormProps) {
  const auth = useAuth();
  const [email, setEmail] = createSignal("");
  const [password, setPassword] = createSignal("");
  const countdown = createRetryCountdown(() => auth.retryAfterMs ?? null);

  const submit = async () => {
    const result = await auth.login(email(), password());
    if (result.success) props.onSuccess?.();
  };

  const handleSubmit = (event: SubmitEvent) => {
    event.preventDefault();
    if (countdown.blocked()) return;
    void submit();
  };

  return (
    <AuthShell containerTestId="login-container" formTestId="login-form" onSubmit={handleSubmit}>
      <AuthHeader title="Sign in to Alphashri" />
      <Show
        when={auth.retryAfterMs != null && auth.error}
        fallback={<Show when={auth.error}>{(error) => <AuthError message={error()} />}</Show>}
      >
        {(message) => (
          <RateLimitNotice
            testId="login-rate-limit"
            message={displayAuthError(message())}
            countdown={countdown}
            onRetry={() => void submit()}
            retryLabel="Sign In"
          />
        )}
      </Show>
      <TextInput
        label="Email"
        id="email"
        name="email"
        type="email"
        data-testid="login-email-input"
        value={email()}
        onChange={(value) => setEmail(value)}
        placeholder="you@example.com"
        required
        autoComplete="email"
        autoFocus
        size="sm"
      />
      <PasswordInput
        label="Password"
        id="password"
        name="password"
        data-testid="login-password-input"
        value={password()}
        onChange={(value) => setPassword(value)}
        required
        autoComplete="current-password"
        size="sm"
      />
      <Button
        type="submit"
        data-testid="login-submit-btn"
        loading={auth.loading}
        disabled={countdown.blocked()}
        fullWidth
      >
        Sign In
      </Button>
      <Show when={props.onSwitchToRegister}>
        {(onSwitch) => (
          <AuthFooter
            prompt="Don't have an account?"
            actionLabel="Create Account"
            onAction={() => {
              auth.clearError();
              onSwitch()();
            }}
            footerTestId="login-footer"
            linkTestId="register-link"
          />
        )}
      </Show>
    </AuthShell>
  );
}

export function validateRegistration(password: string, confirmPassword: string): string | null {
  if (password !== confirmPassword) return "Passwords do not match";
  if (password.length < 6) return "Password must be at least 6 characters";
  return null;
}

export function RegisterForm(props: RegisterFormProps) {
  const auth = useAuth();
  const [email, setEmail] = createSignal("");
  const [displayName, setDisplayName] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [confirmPassword, setConfirmPassword] = createSignal("");
  const [formError, setFormError] = createSignal<string | null>(null);

  const handleSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    setFormError(null);
    const validationError = validateRegistration(password(), confirmPassword());
    if (validationError) {
      setFormError(validationError);
      return;
    }
    const result = await auth.register(email(), password(), displayName() || undefined);
    if (result.success) props.onSuccess?.();
  };

  return (
    <AuthShell
      containerTestId="register-container"
      formTestId="register-form"
      onSubmit={handleSubmit}
    >
      <AuthHeader title="Create your Alphashri account" />
      <Show when={formError() ?? auth.error}>
        {(message) => <AuthError message={message()} />}
      </Show>
      <TextInput
        label="Email"
        id="reg-email"
        name="email"
        type="email"
        data-testid="register-email-input"
        value={email()}
        onChange={(value) => setEmail(value)}
        placeholder="you@example.com"
        required
        autoComplete="email"
        autoFocus
        size="sm"
      />
      <TextInput
        label="Display Name (optional)"
        id="display-name"
        name="display_name"
        data-testid="display-name-input"
        value={displayName()}
        onChange={(value) => setDisplayName(value)}
        autoComplete="name"
        size="sm"
      />
      <PasswordInput
        label="Password"
        id="reg-password"
        name="password"
        description="At least 6 characters"
        data-testid="register-password-input"
        value={password()}
        onChange={(value) => setPassword(value)}
        required
        autoComplete="new-password"
        size="sm"
      />
      <PasswordInput
        label="Confirm Password"
        id="confirm-password"
        name="confirmPassword"
        data-testid="confirm-password-input"
        value={confirmPassword()}
        onChange={(value) => setConfirmPassword(value)}
        required
        autoComplete="new-password"
        size="sm"
      />
      <Button type="submit" data-testid="register-button" loading={auth.loading} fullWidth>
        Create Account
      </Button>
      <Show when={props.onSwitchToLogin}>
        {(onSwitch) => (
          <AuthFooter
            prompt="Already have an account?"
            actionLabel="Sign In"
            onAction={() => {
              auth.clearError();
              setFormError(null);
              onSwitch()();
            }}
            footerTestId="register-footer"
            linkTestId="login-link"
          />
        )}
      </Show>
    </AuthShell>
  );
}
