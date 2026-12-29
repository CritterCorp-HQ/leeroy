import {
  Anchor,
  AppShell,
  Box,
  Burger,
  Container,
  Drawer,
  FocusTrap,
  Group,
  Image,
  Indicator,
  Menu,
  Paper,
  Title,
} from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import {
  IconBuildingCommunity,
  IconCheck,
  IconChevronRight,
  IconKey,
  IconLayoutList,
  IconLogout,
  IconPlus,
  IconSettings,
  IconShieldLock,
  IconUser,
  IconUsers,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  redirect,
  useNavigate,
  useParams,
  useRouterState,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { AccountTokensPage } from "./account/api-tokens.tsx";
import { ConsentPage } from "./account/consent.tsx";
import { Footer } from "./footer.tsx";
import { LanguageMenu, LanguageSubMenu } from "./language-menu.tsx";
import { MilestonePage } from "./milestones/milestone-page.tsx";
import { ProjectPage } from "./projects/project-page.tsx";
import { ProjectsPage } from "./projects/projects-page.tsx";
import { queryClient } from "./query-client.ts";
import { AccountPage } from "./routes/account.tsx";
import { ApiTokensPage } from "./routes/api-tokens.tsx";
import { LoginPage, SetupPage } from "./routes/auth.tsx";
import { GitHubPage } from "./routes/github.tsx";
import { IntakePage } from "./routes/intake-page.tsx";
import { IntakesPage } from "./routes/intakes.tsx";
import { InvitePage } from "./routes/invite.tsx";
import { MembersPage } from "./routes/members.tsx";
import { SystemPage } from "./routes/system.tsx";
import { fetchSystem, systemQueryKey, updateAvailable } from "./routes/system-query.ts";
import { UsersPage } from "./routes/users.tsx";
import { WorkspaceNav } from "./routes/workspace-nav.tsx";
import {
  WorkspaceLayout,
  WorkspaceOverviewPage,
  WorkspaceSettingsPage,
  WorkspacesPage,
} from "./routes/workspaces.tsx";
import { meQuery, safeRedirect, setupQuery, signOut } from "./session.ts";
import { AreaPage } from "./structure/area-page.tsx";
import { AreasPage } from "./structure/areas-page.tsx";
import { ScalesPage } from "./types/scales-page.tsx";
import { TypePage } from "./types/type-page.tsx";
import { TypesPage } from "./types/types-page.tsx";
import { type ViewSearch, validateViewSearch } from "./views/shared.ts";
import { ViewPage } from "./views/view-page.tsx";
import { WorkItemArchivePage } from "./work-items/archive-page.tsx";
import { WorkItemDetailView } from "./work-items/detail.tsx";
import { GlobalQuickCreate } from "./work-items/global-quick-create.tsx";
import { LabelsPage } from "./work-items/labels-page.tsx";

const LAST_WORKSPACE_KEY = "app.lastWorkspace";

/** Whether an update is available (the updater checks hourly); only the owner may ask. */
function useUpdateAvailable(enabled: boolean) {
  const system = useQuery({
    queryKey: systemQueryKey,
    queryFn: fetchSystem,
    retry: false,
    enabled,
    staleTime: 5 * 60_000,
    refetchInterval: 30 * 60_000,
  });
  return updateAvailable(system.data);
}

function readLastWorkspace(): string | null {
  try {
    return localStorage.getItem(LAST_WORKSPACE_KEY);
  } catch {
    return null;
  }
}
function rememberWorkspace(id: string) {
  try {
    localStorage.setItem(LAST_WORKSPACE_KEY, id);
  } catch {
    // Not essential: the workspace list is always one click away.
  }
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });

function AppTitle() {
  const { t } = useTranslation();
  return (
    <Group gap="xs" wrap="nowrap">
      <Image src="/favicon.png" alt="" w={32} h={32} />
      <Title order={4}>{t("common.appName")}</Title>
    </Group>
  );
}

// --- Public pages (no session): first-run setup, login, invitations ---------------

function PublicLayout() {
  const { t } = useTranslation();
  return (
    <Box mih="100vh">
      <Group justify="space-between" p="md">
        <Title order={4}>{t("common.appName")}</Title>
        <LanguageMenu />
      </Group>
      <Container size={460} pb="xl">
        <Image src="/logo.png" alt="" w={180} h={180} mx="auto" mb="lg" />
        <Paper withBorder p={{ base: "md", sm: "xl" }} radius="md">
          <Outlet />
        </Paper>
      </Container>
      <Footer />
    </Box>
  );
}

const publicRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "public",
  component: PublicLayout,
});

const setupRoute = createRoute({
  getParentRoute: () => publicRoute,
  path: "/setup",
  beforeLoad: async () => {
    if (!(await queryClient.fetchQuery(setupQuery)).needed) throw redirect({ to: "/login" });
  },
  component: SetupPage,
});

const loginRoute = createRoute({
  getParentRoute: () => publicRoute,
  path: "/login",
  validateSearch: (search: Record<string, unknown>): { redirect?: string } => {
    const target = safeRedirect(search.redirect);
    return target ? { redirect: target } : {};
  },
  beforeLoad: async () => {
    if ((await queryClient.fetchQuery(setupQuery)).needed) throw redirect({ to: "/setup" });
    if (await queryClient.fetchQuery(meQuery)) throw redirect({ to: "/" });
  },
  component: function Login() {
    const { redirect } = loginRoute.useSearch();
    return <LoginPage redirect={redirect} />;
  },
});

/** A client's request to be let in (ADR 0119); signing in comes back to the very same address. */
const consentRoute = createRoute({
  getParentRoute: () => publicRoute,
  path: "/oauth/authorize",
  beforeLoad: async () => {
    if ((await queryClient.fetchQuery(setupQuery)).needed) throw redirect({ to: "/setup" });
    if (!(await queryClient.fetchQuery(meQuery))) {
      const address = window.location.pathname + window.location.search;
      throw redirect({ to: "/login", search: { redirect: address } });
    }
  },
  component: () => <ConsentPage />,
});

const inviteRoute = createRoute({
  getParentRoute: () => publicRoute,
  path: "/invite/$token",
  component: InvitePage,
});

// The public intake form: no layout, no sign-in (ADR 0110).
const intakeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/intake/$token",
  component: IntakePage,
});

// --- Authenticated app --------------------------------------------------------

function AppLayout() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const me = useQuery(meQuery);
  const { workspaceId } = useParams({ strict: false }) as { workspaceId?: string };
  const user = me.data?.user;
  const workspaces = me.data?.workspaces ?? [];
  const isOwner = user?.instanceRole === "owner";
  const singlePerson = me.data?.singlePerson ?? false;
  const available = useUpdateAvailable(isOwner);
  const currentWorkspace = workspaces.find((b) => b.id === workspaceId);
  // Phones: the navigation is a drawer behind the burger and closes with every navigation.
  const [navOpened, nav] = useDisclosure(false);
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  // biome-ignore lint/correctness/useExhaustiveDependencies: closes on navigation only
  useEffect(() => nav.close(), [pathname]);

  return (
    <AppShell header={{ height: 56 }} padding="md">
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between" wrap="nowrap">
          <Group gap="sm" wrap="nowrap">
            {currentWorkspace && (
              <Burger
                opened={navOpened}
                onClick={nav.toggle}
                hiddenFrom="sm"
                size="sm"
                aria-label={t("shell.navigation")}
              />
            )}
            <Anchor component={Link} to="/" underline="never" c="inherit">
              <AppTitle />
            </Anchor>
          </Group>
          <Group gap="sm" wrap="nowrap">
            {currentWorkspace && <GlobalQuickCreate />}
            {user && (
              <Menu position="bottom-end" withinPortal>
                <Menu.Target>
                  <Anchor
                    component="button"
                    type="button"
                    c="black"
                    aria-label={
                      available ? `${user.name} – ${t("system.updates.indicator")}` : user.name
                    }
                  >
                    <Indicator color="success" size={8} offset={2} disabled={!available}>
                      <IconUser size={20} stroke={1.5} style={{ display: "block" }} />
                    </Indicator>
                  </Anchor>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Label>{t("shell.loggedInAs", { name: user.name })}</Menu.Label>
                  {!singlePerson && (
                    <Menu.Sub>
                      <Menu.Sub.Target>
                        <Menu.Sub.Item
                          leftSection={<IconBuildingCommunity size={14} />}
                          rightSection={<IconChevronRight size={14} />}
                        >
                          {t("shell.workspace")}
                        </Menu.Sub.Item>
                      </Menu.Sub.Target>
                      <Menu.Sub.Dropdown>
                        {workspaces.map((b) => (
                          <Menu.Item
                            key={b.id}
                            rightSection={b.id === workspaceId ? <IconCheck size={14} /> : null}
                            onClick={() =>
                              navigate({
                                to: "/workspaces/$workspaceId",
                                params: { workspaceId: b.id },
                              })
                            }
                          >
                            {b.name}
                          </Menu.Item>
                        ))}
                        {workspaces.length > 0 && <Menu.Divider />}
                        <Menu.Item
                          leftSection={<IconPlus size={14} />}
                          onClick={() => navigate({ to: "/workspaces" })}
                        >
                          {t("shell.newWorkspace")}
                        </Menu.Item>
                      </Menu.Sub.Dropdown>
                    </Menu.Sub>
                  )}
                  <LanguageSubMenu />
                  <Menu.Divider />
                  {!singlePerson && (
                    <Menu.Item
                      component={Link}
                      to="/workspaces"
                      leftSection={<IconLayoutList size={14} />}
                    >
                      {t("shell.allWorkspaces")}
                    </Menu.Item>
                  )}
                  <Menu.Item
                    component={Link}
                    to="/account"
                    leftSection={<IconShieldLock size={14} />}
                  >
                    {t("shell.account")}
                  </Menu.Item>
                  <Menu.Item
                    component={Link}
                    to="/account/api-tokens"
                    leftSection={<IconKey size={14} />}
                  >
                    {t("shell.apiTokens")}
                  </Menu.Item>
                  {isOwner && !singlePerson && (
                    <Menu.Item
                      component={Link}
                      to="/admin/users"
                      leftSection={<IconUsers size={14} />}
                    >
                      {t("nav.users")}
                    </Menu.Item>
                  )}
                  {isOwner && (
                    <Menu.Item
                      component={Link}
                      to="/admin/system"
                      leftSection={<IconSettings size={14} />}
                      rightSection={
                        available ? (
                          <Box w={8} h={8} bg="success" style={{ borderRadius: "50%" }} />
                        ) : null
                      }
                    >
                      {t("nav.system")}
                    </Menu.Item>
                  )}
                  <Menu.Item
                    leftSection={<IconLogout size={14} />}
                    onClick={async () => {
                      await signOut();
                      await navigate({ to: "/login" });
                    }}
                  >
                    {t("shell.logout")}
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
            )}
          </Group>
        </Group>
      </AppShell.Header>
      {currentWorkspace && (
        // Phones only; on wider screens the navigation is part of the page (see WorkspaceLayout).
        <Drawer
          opened={navOpened}
          onClose={nav.close}
          hiddenFrom="sm"
          size={300}
          padding={0}
          withCloseButton={false}
          title={null}
        >
          <FocusTrap.InitialFocus />
          <WorkspaceNav workspaceId={currentWorkspace.id} name={currentWorkspace.name} />
        </Drawer>
      )}
      <AppShell.Main>
        <Outlet />
        <Footer version={me.data?.version} />
      </AppShell.Main>
    </AppShell>
  );
}

/** Route guard: first-run setup pending → /setup; nobody logged in → /login. */
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  beforeLoad: async ({ location }) => {
    if ((await queryClient.fetchQuery(setupQuery)).needed) throw redirect({ to: "/setup" });
    const me = await queryClient.fetchQuery(meQuery);
    if (!me) throw redirect({ to: "/login", search: { redirect: location.href } });
    return { me };
  },
  component: AppLayout,
});

/**
 * `/` goes to the last used workspace, or the workspace list. In single-person mode the account's
 * only workspace always exists (the server creates it with the first `/me`).
 */
const indexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  beforeLoad: ({ context: { me } }) => {
    const last = me.workspaces.find((b) => b.id === readLastWorkspace()) ?? me.workspaces[0];
    if (last) throw redirect({ to: "/workspaces/$workspaceId", params: { workspaceId: last.id } });
    if (me.singlePerson) throw new Error("single-person mode: the account has no workspace");
    throw redirect({ to: "/workspaces" });
  },
});

/** Single-person mode: screens about sharing and choosing workspaces lead to the workspace. */
const notInSinglePerson = ({ context: { me } }: { context: { me: { singlePerson: boolean } } }) => {
  if (me.singlePerson) throw redirect({ to: "/" });
};

const workspacesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/workspaces",
  beforeLoad: notInSinglePerson,
  component: WorkspacesPage,
});

const workspaceRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/workspaces/$workspaceId",
  // Fresh membership data, so a workspace that was just created, left or deleted is handled.
  beforeLoad: async ({ params }) => {
    const me = await queryClient.fetchQuery(meQuery);
    if (!me?.workspaces.some((b) => b.id === params.workspaceId))
      throw redirect({ to: "/workspaces" });
    rememberWorkspace(params.workspaceId);
  },
  component: WorkspaceLayout,
});
const workspaceOverviewRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/",
  component: WorkspaceOverviewPage,
});
const workspaceSettingsRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/settings",
  component: WorkspaceSettingsPage,
});
const intakesRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/intakes",
  component: IntakesPage,
});
const githubRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/github",
  component: GitHubPage,
});
const membersRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/members",
  beforeLoad: notInSinglePerson,
  component: MembersPage,
});

const apiTokensRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/api-tokens",
  component: ApiTokensPage,
});

// The app's own screens go here, as children of `workspaceRoute`.
const areasRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/areas",
  component: AreasPage,
});
const areaRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/areas/$areaId",
  component: function Area() {
    const { areaId } = areaRoute.useParams();
    return <AreaPage key={areaId} areaId={areaId} />;
  },
});
const areaArchiveRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/areas/$areaId/archive",
  component: function AreaArchive() {
    const { areaId } = areaArchiveRoute.useParams();
    return <WorkItemArchivePage key={areaId} areaId={areaId} />;
  },
});
const subAreaRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/areas/$areaId/sub-areas/$subAreaId",
  component: function SubArea() {
    const { areaId, subAreaId } = subAreaRoute.useParams();
    return <AreaPage key={subAreaId} areaId={areaId} subAreaId={subAreaId} />;
  },
});
const projectsRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/projects",
  component: ProjectsPage,
});
const projectRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/projects/$projectId",
  component: function Project() {
    const { projectId } = projectRoute.useParams();
    return <ProjectPage key={projectId} projectId={projectId} />;
  },
});
const milestoneRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/milestones/$milestoneId",
  component: function Milestone() {
    const { milestoneId } = milestoneRoute.useParams();
    return <MilestonePage key={milestoneId} milestoneId={milestoneId} />;
  },
});
const typesRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/types",
  component: TypesPage,
});
const typeRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/types/$typeId",
  component: function Type() {
    const { typeId } = typeRoute.useParams();
    return <TypePage key={typeId} typeId={typeId} />;
  },
});
const scalesRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/weight-scales",
  component: ScalesPage,
});
const labelsRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/labels",
  component: LabelsPage,
});

/** All work items of the workspace, filtered and displayed as the URL says. */
const allItemsRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/work-items",
  validateSearch: validateViewSearch,
  component: function AllItems() {
    const search = allItemsRoute.useSearch();
    const navigate = allItemsRoute.useNavigate();
    return (
      <ViewPage search={search} onSearch={(next) => navigate({ search: next, replace: true })} />
    );
  },
});
/** A saved view; the URL holds filter and display while they differ from the saved ones. */
const viewRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/views/$viewId",
  validateSearch: validateViewSearch,
  component: function View() {
    const { viewId } = viewRoute.useParams();
    const search = viewRoute.useSearch();
    const navigate = viewRoute.useNavigate();
    return (
      <ViewPage
        key={viewId}
        viewId={viewId}
        search={search}
        onSearch={(next) => navigate({ search: next, replace: true })}
      />
    );
  },
});

/**
 * A work item has one URL. Opened from a list it slides in as a drawer over that list (the list
 * passes where it came from in the history state); opened directly it is a full page.
 */
const workItemRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/work-items/$workItemId",
  component: function WorkItem() {
    const { workspaceId, workItemId } = workItemRoute.useParams();
    const navigate = useNavigate();
    const peek = useRouterState({ select: (state) => state.location.state.peek });
    if (!peek) {
      return (
        <WorkItemDetailView
          workItemId={workItemId}
          onDeleted={() => navigate({ to: "/workspaces/$workspaceId", params: { workspaceId } })}
        />
      );
    }
    const close = () => window.history.back();
    return (
      <>
        {"view" in peek ? (
          <ViewPage
            viewId={peek.view.viewId}
            search={peek.view.search}
            onSearch={(search) =>
              peek.view.viewId
                ? navigate({
                    to: "/workspaces/$workspaceId/views/$viewId",
                    params: { workspaceId, viewId: peek.view.viewId },
                    search,
                  })
                : navigate({
                    to: "/workspaces/$workspaceId/work-items",
                    params: { workspaceId },
                    search,
                  })
            }
          />
        ) : "milestoneId" in peek ? (
          <MilestonePage milestoneId={peek.milestoneId} />
        ) : "projectId" in peek ? (
          <ProjectPage projectId={peek.projectId} />
        ) : (
          <AreaPage areaId={peek.areaId} subAreaId={peek.subAreaId} />
        )}
        <Drawer opened onClose={close} position="right" size="xl" padding="md" title={null}>
          <WorkItemDetailView workItemId={workItemId} onDeleted={close} />
        </Drawer>
      </>
    );
  },
});

const accountSettingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/account",
  component: AccountPage,
});

const accountTokensRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/account/api-tokens",
  component: AccountTokensPage,
});

const systemRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/system",
  // Only the instance owner sees (and may use) the system page; the API enforces it as well.
  beforeLoad: ({ context: { me } }) => {
    if (me.user.instanceRole !== "owner") throw redirect({ to: "/" });
  },
  component: SystemPage,
});

const usersRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/users",
  // Instance owner only; the API enforces it as well. Single-person mode has no other users.
  beforeLoad: ({ context: { me } }) => {
    if (me.user.instanceRole !== "owner" || me.singlePerson) throw redirect({ to: "/" });
  },
  component: UsersPage,
});

export const router = createRouter({
  routeTree: rootRoute.addChildren([
    publicRoute.addChildren([setupRoute, loginRoute, inviteRoute, consentRoute]),
    intakeRoute,
    appRoute.addChildren([
      indexRoute,
      workspacesRoute,
      workspaceRoute.addChildren([
        workspaceOverviewRoute,
        areasRoute,
        areaRoute,
        areaArchiveRoute,
        subAreaRoute,
        projectsRoute,
        projectRoute,
        milestoneRoute,
        allItemsRoute,
        viewRoute,
        workItemRoute,
        labelsRoute,
        typesRoute,
        typeRoute,
        scalesRoute,
        membersRoute,
        intakesRoute,
        githubRoute,
        apiTokensRoute,
        workspaceSettingsRoute,
      ]),
      accountSettingsRoute,
      accountTokensRoute,
      systemRoute,
      usersRoute,
    ]),
  ]),
});

declare module "@tanstack/history" {
  interface HistoryState {
    /** Set by a work item list that opens an item as a drawer: the list to show behind it. */
    peek?:
      | { areaId: string; subAreaId?: string }
      | { projectId: string }
      | { milestoneId: string }
      | { view: { viewId?: string; search: ViewSearch } };
  }
}

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
