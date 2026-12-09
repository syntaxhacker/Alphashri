import { Show, createMemo, useContext } from "solid-js";
import { IconLogout } from "../common/Icons";
import { Avatar, Box, Group, Text, Menu, MenuTarget, MenuDropdown, MenuItem } from "@/ui";
import { AuthContext } from "../auth/AuthProvider";


declare global {
  interface Window {
    __ALPHASHRI_USER__?: {
      displayName: string;
      email: string;
    };
    handleLogout?: () => void;
  }
}

/** `@` and `.` are the only word boundaries in an address. Mark them as break
 *  opportunities so a long email wraps between tokens instead of being clipped
 *  mid-token; `<wbr>` contributes no text, so the full address stays in the DOM. */
function breakableEmail(email: string) {
  return email.split(/(@|\.)/).map((part) => (
    <>
      {part}{(part === "@" || part === ".") && <wbr />}
    </>
  ));
}

export function UserButton(props: { collapsed?: boolean }) {
  const collapsed = () => props.collapsed ?? false;
  // Prefer the auth context so the button re-renders when the user loads.
  // Fall back to the window global for Storybook (no provider) and tests.
  const auth = useContext(AuthContext);
  const user = createMemo(() =>
    auth?.user
      ? {
          displayName: auth.user.display_name || auth.user.email?.split("@")[0] || "User",
          email: auth.user.email,
        }
      : window.__ALPHASHRI_USER__ || { displayName: "User", email: "user@example.com" },
  );

  const handleLogout = () => {
    if (window.handleLogout) {
      window.handleLogout();
    }
  };

  return (
    <Menu position="right-start" offset={8} shadow="md">
      <MenuTarget>
        <button
          type="button"
          data-testid="user-menu-trigger"
          id="user-button"
          className="block w-full p-2 text-fin-text rounded-fin hover:bg-fin-surface-alt"
          style={{ padding: collapsed() ? "8px" : undefined }}
        >
          <Show
            when={!collapsed()}
            fallback={
              <Group justify="center" wrap="nowrap">
                <Avatar radius="xl" alt={user().displayName} data-testid="user-avatar" />
              </Group>
            }
          >
            <Box data-testid="user-info" className="flex min-w-0 flex-col gap-0.5">
              <Box className="flex min-w-0 items-center gap-1.5">
                <Avatar
                  size={24}
                  radius="xl"
                  alt={user().displayName}
                  data-testid="user-avatar"
                />
                <Text size="xs" fw={500} truncate data-testid="user-display-name">
                  {user().displayName}
                </Text>
              </Box>

              {/* The address gets its own full-width line: beside the avatar it
                  had ~34px and broke mid-token. Normal wrapping plus the <wbr>
                  seams after @ and . keeps breaks at token boundaries. */}
              <Text
                c="dimmed"
                size="xs"
                title={user().email}
                className="w-full"
                style={{ "overflow-wrap": "normal", "word-break": "normal" }}
                data-testid="user-email"
              >
                {breakableEmail(user().email)}
              </Text>
            </Box>
          </Show>
        </button>
      </MenuTarget>

      <MenuDropdown data-testid="user-menu-dropdown">
        <MenuItem
          leftSection={<IconLogout size={14} />}
          onClick={handleLogout}
          color="error"
          data-testid="logout-button"
        >
          Logout
        </MenuItem>
      </MenuDropdown>
    </Menu>
  );
}
