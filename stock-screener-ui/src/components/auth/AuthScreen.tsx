import { Show, createSignal } from "solid-js";
import { LoginForm, RegisterForm } from "./LoginForm";

/**
 * Unauthenticated entry screen: toggles between the login and register forms.
 * Lazily loaded from App.tsx so the auth forms stay out of the initial bundle.
 */
export default function AuthScreen() {
  const [showRegister, setShowRegister] = createSignal(false);

  return (
    <Show
      when={showRegister()}
      fallback={<LoginForm onSwitchToRegister={() => setShowRegister(true)} />}
    >
      <RegisterForm onSwitchToLogin={() => setShowRegister(false)} />
    </Show>
  );
}
