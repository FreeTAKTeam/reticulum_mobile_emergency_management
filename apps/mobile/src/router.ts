import { createRouter, createWebHistory, type RouteRecordRaw } from "vue-router";

import { appMode } from "./composables/useAppMode";
import { hudSettings } from "./composables/useHudSettings";
import { settingsRoutes } from "./settingsRoutes";
import { homePathFor, isRouteAllowed } from "./utils/appMode";
import { isHudDemoRoute } from "./utils/hudDemoGate";

const routes: RouteRecordRaw[] = [
  {
    path: "/",
    redirect: () => homePathFor(appMode.value),
  },
  {
    path: "/messages",
    name: "messages",
    component: () => import("./views/ActionMessagesView.vue"),
  },
  {
    path: "/inbox",
    name: "inbox",
    component: () => import("./views/InboxView.vue"),
  },
  {
    path: "/checklists",
    name: "checklists",
    component: () => import("./views/ChecklistView.vue"),
  },
  {
    path: "/checklists/:checklistId",
    name: "checklist-detail",
    component: () => import("./views/ChecklistDetailView.vue"),
  },
  {
    path: "/messages/help",
    name: "message-status-help",
    component: () => import("./views/MessageStatusHelpView.vue"),
  },
  {
    path: "/events",
    name: "events",
    component: () => import("./views/EventsView.vue"),
  },
  {
    path: "/events/help",
    name: "event-mecp-help",
    component: () => import("./views/EventMecpHelpView.vue"),
  },
  {
    path: "/dashboard",
    name: "dashboard",
    component: () => import("./views/DashboardView.vue"),
  },
  {
    path: "/settings",
    name: "settings",
    component: () => import("./views/SettingsView.vue"),
  },
  {
    path: "/settings/teams",
    name: "manage-teams",
    component: () => import("./views/ManageTeamsView.vue"),
  },
  ...settingsRoutes,
  {
    path: "/setup",
    name: "setup",
    component: () => import("./views/SetupWizardView.vue"),
  },
  {
    path: "/peers",
    name: "peers",
    component: () => import("./views/PeersDiscoveryView.vue"),
  },
  {
    path: "/library/:tab(videos)?",
    name: "library",
    component: () => import("./views/LibraryView.vue"),
  },
  {
    // Notifications of earlier versions still open this path.
    path: "/videos",
    redirect: "/library/videos",
  },
  {
    path: "/telemetry",
    name: "telemetry",
    component: () => import("./views/TelemetryMapView.vue"),
  },
  {
    path: "/hud",
    name: "vehicle-hud",
    component: () => import("./views/VehicleHudView.vue"),
    beforeEnter: (to) => hudSettings.value.enabled || isHudDemoRoute(to.query)
      ? true
      : { name: "settings-vehicle-hud" },
  },
];

export const router = createRouter({
  history: createWebHistory(),
  routes,
});

// Essential mode: notification taps, old links and typed URLs to hidden screens land on chat.
router.beforeEach((to) => (isRouteAllowed(appMode.value, to.name) ? true : homePathFor(appMode.value)));
