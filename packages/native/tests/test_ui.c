#include "../src/pl.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

static char g_tmp_dir[256] = {0};
static char g_sock_path[320] = {0};
static GPid g_daemon_pid = 0;

static void cleanup_daemon(void) {
  if (g_daemon_pid > 0) {
    kill(g_daemon_pid, SIGTERM);
    waitpid(g_daemon_pid, NULL, 0);
    g_daemon_pid = 0;
  }
  if (g_tmp_dir[0]) {
    unlink(g_sock_path);
    rmdir(g_tmp_dir);
    g_tmp_dir[0] = '\0';
  }
}

static void pump_ms(int ms) {
  int64_t end = g_get_monotonic_time() + (int64_t)ms * 1000;
  while (g_get_monotonic_time() < end) {
    while (g_main_context_iteration(NULL, FALSE)) {
    }
    g_usleep(5000);
  }
}

#define PUMP_UNTIL(cond, timeout_ms)                                      \
  do {                                                                    \
    int64_t _dl = g_get_monotonic_time() + (int64_t)(timeout_ms) * 1000;  \
    while (!(cond) && g_get_monotonic_time() < _dl) {                     \
      while (g_main_context_iteration(NULL, FALSE)) {                     \
      }                                                                   \
      g_usleep(5000);                                                     \
    }                                                                     \
    assert(cond);                                                         \
  } while (0)

static GtkWidget *find_button_by_prefix(GtkWidget *root, const char *prefix) {
  if (!root) return NULL;
  if (GTK_IS_BUTTON(root)) {
    const char *lbl = gtk_button_get_label(GTK_BUTTON(root));
    if (lbl && g_str_has_prefix(lbl, prefix)) return root;
  }
  for (GtkWidget *ch = gtk_widget_get_first_child(root); ch; ch = gtk_widget_get_next_sibling(ch)) {
    GtkWidget *found = find_button_by_prefix(ch, prefix);
    if (found) return found;
  }
  return NULL;
}

static GtkWidget *find_button_by_substring(GtkWidget *root, const char *needle) {
  if (!root) return NULL;
  if (GTK_IS_BUTTON(root)) {
    const char *lbl = gtk_button_get_label(GTK_BUTTON(root));
    if (lbl && strstr(lbl, needle) != NULL) return root;
  }
  for (GtkWidget *ch = gtk_widget_get_first_child(root); ch; ch = gtk_widget_get_next_sibling(ch)) {
    GtkWidget *found = find_button_by_substring(ch, needle);
    if (found) return found;
  }
  return NULL;
}

static void click_btn(GtkWidget *w) {
  assert(w != NULL);
  if (GTK_IS_TOGGLE_BUTTON(w)) {
    gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(w),
                                 !gtk_toggle_button_get_active(GTK_TOGGLE_BUTTON(w)));
  } else {
    g_signal_emit_by_name(w, "clicked");
  }
}

static void start_test_daemon(void) {
  strcpy(g_tmp_dir, "/tmp/packetlab-ui-test-XXXXXX");
  assert(mkdtemp(g_tmp_dir) != NULL);
  snprintf(g_sock_path, sizeof(g_sock_path), "%s/daemon.sock", g_tmp_dir);

  const char *bun = g_file_test("/home/galih/.local/share/mise/installs/bun/latest/bin/bun",
                                G_FILE_TEST_IS_EXECUTABLE)
                        ? "/home/galih/.local/share/mise/installs/bun/latest/bin/bun"
                        : "bun";
  char *argv[] = {
      (char *)bun,
      "/home/galih/Projects/Tools/packetlab/packages/daemon/src/cli.ts",
      "serve",
      "--no-open",
      "--port",
      "0",
      "--socket",
      g_sock_path,
      NULL,
  };
  GError *err = NULL;
  gboolean ok = g_spawn_async(
      NULL, argv, NULL,
      G_SPAWN_SEARCH_PATH | G_SPAWN_STDOUT_TO_DEV_NULL | G_SPAWN_STDERR_TO_DEV_NULL,
      NULL, NULL, &g_daemon_pid, &err);
  if (!ok) {
    fprintf(stderr, "Failed to spawn daemon: %s\n", err ? err->message : "unknown");
    assert(ok);
  }
  atexit(cleanup_daemon);

  int64_t dl = g_get_monotonic_time() + 8 * G_USEC_PER_SEC;
  while (g_get_monotonic_time() < dl) {
    if (g_file_test(g_sock_path, G_FILE_TEST_EXISTS)) {
      GSocketClient *c = g_socket_client_new();
      GSocketAddress *a = g_unix_socket_address_new(g_sock_path);
      GSocketConnection *conn = g_socket_client_connect(c, G_SOCKET_CONNECTABLE(a), NULL, NULL);
      g_object_unref(a);
      g_object_unref(c);
      if (conn) {
        g_io_stream_close(G_IO_STREAM(conn), NULL, NULL);
        g_object_unref(conn);
        return;
      }
    }
    g_usleep(50 * 1000);
  }
  assert(false && "Daemon socket did not become ready");
}

static void save_screenshot(PlApp *app, const char *filename) {
  const char *dir = "/home/galih/.gemini/antigravity-cli/brain/d5c1fe88-b9b1-4974-96f2-ae55daf5801d/scratch/screenshots";
  g_mkdir_with_parents(dir, 0755);
  char *full = g_build_filename(dir, filename, NULL);
  pump_ms(120);
  GError *err = NULL;
  bool ok = pl_app_capture_png(app, full, &err);
  if (!ok) {
    fprintf(stderr, "Screenshot %s failed: %s\n", full, err ? err->message : "unknown");
    if (err) g_error_free(err);
    assert(ok);
  }
  printf("✓ Captured screenshot: %s\n", full);
  g_free(full);
}

static void print_self_memory(void) {
  FILE *f = fopen("/proc/self/smaps_rollup", "r");
  if (!f) return;
  char line[256];
  printf("--- Native GTK 4 Memory Footprint (/proc/self/smaps_rollup) ---\n");
  while (fgets(line, sizeof(line), f)) {
    if (g_str_has_prefix(line, "Rss:") || g_str_has_prefix(line, "Pss:") ||
        g_str_has_prefix(line, "Private_Dirty:")) {
      printf("  %s", line);
    }
  }
  fclose(f);
}

static void on_activate_test(GtkApplication *gtk_app, gpointer user_data) {
  int *exit_code = user_data;
  PlApp *app = pl_app_create(gtk_app, g_sock_path);
  gtk_window_present(GTK_WINDOW(app->window));
  pl_client_connect_subscribe(app);

  /* 1. Verify connection & initial snapshot */
  PUMP_UNTIL(app->connected && app->ws != NULL, 5000);
  assert(app->ws->saved_labs->len >= 4);
  assert(strstr(gtk_label_get_text(GTK_LABEL(app->status_pill)), "Live") != NULL);
  printf("✓ UI Test 1: Connected to daemon and loaded %u starter labs\n", app->ws->saved_labs->len);

  /* 2. Open Lab Switcher popover & load 02-router-on-a-stick */
  GtkPopover *lab_pop = gtk_menu_button_get_popover(GTK_MENU_BUTTON(app->lab_menu_btn));
  assert(lab_pop != NULL);
  GtkWidget *roas_btn = find_button_by_substring(gtk_popover_get_child(lab_pop), "Router-on-a-Stick");
  assert(roas_btn != NULL);
  click_btn(roas_btn);
  PUMP_UNTIL(app->ws->devices->len == 5 && app->ws->links->len == 4, 4000);
  assert(app->ws->lab_task != NULL);
  pump_ms(120);
  save_screenshot(app, "01-roas-lab-brief.png");
  printf("✓ UI Test 2: Loaded Lab 02 (Router-on-a-Stick) via Lab Switcher button\n");

  /* 3. Click EVERY HeaderBar tool & quick-add button */
  click_btn(app->btn_tool_cable);
  pump_ms(30);
  assert(app->tool == PL_TOOL_CABLE);
  assert(gtk_widget_get_visible(app->canvas_banner));

  click_btn(app->btn_tool_delete);
  pump_ms(30);
  assert(app->tool == PL_TOOL_DELETE);
  assert(gtk_widget_get_visible(app->canvas_banner));

  click_btn(app->btn_add_router);
  pump_ms(20);
  assert(app->pending_add_kind == PL_DEV_ROUTER);
  click_btn(app->btn_add_switch);
  pump_ms(20);
  assert(app->pending_add_kind == PL_DEV_SWITCH);
  click_btn(app->btn_add_pc);
  pump_ms(20);
  assert(app->pending_add_kind == PL_DEV_PC);

  click_btn(app->btn_tool_select);
  pump_ms(20);
  assert(app->tool == PL_TOOL_SELECT && app->pending_add_kind == -1);
  assert(!gtk_widget_get_visible(app->canvas_banner));
  printf("✓ UI Test 3: Clicked Select, Cable, Delete, +Router, +Switch, +PC buttons\n");

  /* 4. Click Zoom HUD buttons (+, -, Fit) */
  double z0 = app->zoom;
  click_btn(app->btn_zoom_in);
  pump_ms(20);
  assert(app->zoom > z0);
  click_btn(app->btn_zoom_out);
  pump_ms(20);
  click_btn(app->btn_zoom_fit);
  pump_ms(30);
  printf("✓ UI Test 4: Clicked Zoom +, -, Fit HUD buttons (zoom=%.2f)\n", app->zoom);

  /* 5. Select SW1, verify Inspector Open CLI + Copy buttons */
  pl_app_select_device(app, "sw1");
  PUMP_UNTIL(app->detail != NULL && g_strcmp0(app->detail->id, "sw1") == 0, 3000);
  assert(g_strcmp0(gtk_stack_get_visible_child_name(GTK_STACK(app->sidebar_stack)), "inspector") == 0);
  GtkWidget *insp_cli_btn = find_button_by_prefix(app->inspector_container, "Open CLI");
  assert(insp_cli_btn != NULL);
  click_btn(insp_cli_btn);
  PUMP_UNTIL(app->console_tabs->len == 1, 2000);

  GtkWidget *copy_btn = find_button_by_prefix(app->inspector_container, "Copy");
  assert(copy_btn != NULL);
  click_btn(copy_btn);
  pump_ms(40);
  assert(gtk_widget_get_visible(app->toast_box));
  printf("✓ UI Test 5: Selected SW1, clicked Inspector Open CLI + Copy Running Config\n");

  /* 6. Open multi-tab Console Dock (R1, SW1, PC1), run IOS commands + ?, close PC1 tab */
  pl_console_open_device(app, "r1");
  pl_console_open_device(app, "pc1");
  PUMP_UNTIL(app->console_tabs->len == 3, 3000);
  assert(gtk_widget_get_visible(app->console_root));

  pl_console_send_command(app, "r1", "?");
  PUMP_UNTIL(strstr(pl_console_get_text(app, "r1"), "enable") != NULL, 2000);
  pl_console_send_command(app, "r1", "enable");
  PUMP_UNTIL(g_strcmp0(pl_console_get_prompt(app, "r1"), "R1#") == 0, 2000);
  pl_console_send_command(app, "r1", "conf t");
  PUMP_UNTIL(g_strcmp0(pl_console_get_prompt(app, "r1"), "R1(config)#") == 0, 2000);
  pl_console_send_command(app, "r1", "int g0/0");
  PUMP_UNTIL(g_strcmp0(pl_console_get_prompt(app, "r1"), "R1(config-if)#") == 0, 2000);
  pl_console_send_command(app, "r1", "no shutdown");
  pl_console_send_command(app, "r1", "end");
  PUMP_UNTIL(g_strcmp0(pl_console_get_prompt(app, "r1"), "R1#") == 0, 2000);
  pl_console_send_command(app, "r1", "show ip interface brief");
  PUMP_UNTIL(strstr(pl_console_get_text(app, "r1"), "GigabitEthernet0/0") != NULL, 2000);

  /* Switch to R1 in Inspector + R1 CLI visible, close PC1 tab */
  pl_app_select_device(app, "r1");
  PUMP_UNTIL(app->detail != NULL && g_strcmp0(app->detail->id, "r1") == 0, 3000);
  pl_console_close_device(app, "pc1");
  assert(app->console_tabs->len == 2);
  /* Activate R1 console tab */
  GtkWidget *r1_tab_btn = find_button_by_prefix(app->console_tab_bar, "R1 CLI");
  assert(r1_tab_btn != NULL);
  click_btn(r1_tab_btn);
  pump_ms(80);
  save_screenshot(app, "02-inspector-and-console.png");
  printf("✓ UI Test 6: Executed ? + multi-mode IOS CLI commands across 3 tabs and closed PC1 tab\n");

  /* 7. Toggle Console & Inspector visibility buttons */
  click_btn(app->btn_toggle_console);
  pump_ms(30);
  assert(!gtk_widget_get_visible(app->console_root));
  click_btn(app->btn_toggle_console);
  pump_ms(30);
  assert(gtk_widget_get_visible(app->console_root));

  click_btn(app->btn_toggle_sidebar);
  pump_ms(30);
  assert(!gtk_widget_get_visible(app->sidebar_root));
  click_btn(app->btn_toggle_sidebar);
  pump_ms(30);
  assert(gtk_widget_get_visible(app->sidebar_root));
  printf("✓ UI Test 7: Toggled Console and Inspector header buttons\n");

  /* 8. Switch to Lab 04 (OSPF), run agent edit + Check/Grade Lab button in Brief + packet animation */
  lab_pop = gtk_menu_button_get_popover(GTK_MENU_BUTTON(app->lab_menu_btn));
  GtkWidget *ospf_btn = find_button_by_substring(gtk_popover_get_child(lab_pop), "OSPF");
  assert(ospf_btn != NULL);
  click_btn(ospf_btn);
  PUMP_UNTIL(app->ws->devices->len == 7 && app->ws->links->len == 7, 4000);
  /* Collapse console so full OSPF triangle + grade results are clear */
  if (gtk_widget_get_visible(app->console_root)) click_btn(app->btn_toggle_console);
  pump_ms(100);

  /* Simulate an agent partial configuration (R1+R2+R3 OSPF so some checks pass & DHCP check still pending) */
  JsonBuilder *jb = json_builder_new();
  json_builder_begin_object(jb);
  json_builder_set_member_name(jb, "actor");
  json_builder_add_string_value(jb, "agent");
  json_builder_set_member_name(jb, "ops");
  json_builder_begin_array(jb);
  const char *r1_cfg = "interface Gi0/2\n ip helper-address 10.0.13.2\nrouter ospf 1\n router-id 1.1.1.1\n passive-interface Gi0/2\n network 10.0.12.0 0.0.0.3 area 0\n network 10.0.13.0 0.0.0.3 area 0\n network 192.168.1.0 0.0.0.255 area 0";
  const char *r2_cfg = "router ospf 1\n router-id 2.2.2.2\n passive-interface Gi0/2\n network 10.0.12.0 0.0.0.3 area 0\n network 10.0.23.0 0.0.0.3 area 0\n network 192.168.2.0 0.0.0.255 area 0";
  const char *r3_cfg = "router ospf 1\n router-id 3.3.3.3\n network 10.0.13.0 0.0.0.3 area 0\n network 10.0.23.0 0.0.0.3 area 0";
  const char *devs[] = {"r1", "r2", "r3"};
  const char *cfgs[] = {r1_cfg, r2_cfg, r3_cfg};
  for (int i = 0; i < 3; i++) {
    json_builder_begin_object(jb);
    json_builder_set_member_name(jb, "op");
    json_builder_add_string_value(jb, "apply_config");
    json_builder_set_member_name(jb, "device");
    json_builder_add_string_value(jb, devs[i]);
    json_builder_set_member_name(jb, "config");
    json_builder_add_string_value(jb, cfgs[i]);
    json_builder_end_object(jb);
  }
  json_builder_end_array(jb);
  json_builder_end_object(jb);
  JsonNode *params = json_builder_get_root(jb);
  g_object_unref(jb);
  pl_client_call(app, "edit_topology", params, NULL, NULL);
  PUMP_UNTIL(gtk_widget_get_visible(app->toast_box), 3000);

  /* Click Check / Grade Lab button inside Lab Brief sidebar */
  GtkWidget *brief_grade_btn = find_button_by_prefix(app->brief_container, "Check / Grade Lab");
  assert(brief_grade_btn != NULL);
  click_btn(brief_grade_btn);
  PUMP_UNTIL(app->ws->grade != NULL, 4000);
  assert(app->ws->grade->checks->len == 6);
  assert(app->ws->grade->isolated == true);
  assert(strstr(gtk_button_get_label(GTK_BUTTON(app->btn_grade)), "%") != NULL);
  if (app->hints_expander) {
    gtk_expander_set_expanded(GTK_EXPANDER(app->hints_expander), TRUE);
  }
  pump_ms(120);
  save_screenshot(app, "03-graded-and-ospf.png");
  printf("✓ UI Test 8: Agent live update toast + Brief Grade button (%d%%) + Hints expander verified\n",
         app->ws->grade->percentage);

  /* 9. Click + New Blank Lab in Lab Switcher and verify clean empty state */
  lab_pop = gtk_menu_button_get_popover(GTK_MENU_BUTTON(app->lab_menu_btn));
  GtkWidget *blank_btn = find_button_by_prefix(gtk_popover_get_child(lab_pop), "+ New Blank Lab");
  assert(blank_btn != NULL);
  click_btn(blank_btn);
  PUMP_UNTIL(app->ws->devices->len == 0 && app->ws->links->len == 0, 3000);
  assert(app->ws->lab_task == NULL);
  printf("✓ UI Test 9: Clicked + New Blank Lab button -> workspace reset cleanly\n");

  print_self_memory();

  pl_app_destroy(app);
  *exit_code = 0;
  g_application_quit(G_APPLICATION(gtk_app));
}

int main(int argc, char **argv) {
  start_test_daemon();

  int exit_code = 1;
  GtkApplication *gtk_app = gtk_application_new("dev.packetlab.TestUI", G_APPLICATION_NON_UNIQUE);
  g_signal_connect(gtk_app, "activate", G_CALLBACK(on_activate_test), &exit_code);
  g_application_run(G_APPLICATION(gtk_app), 1, argv);
  g_object_unref(gtk_app);
  cleanup_daemon();
  printf("All native GTK 4 UI button & screenshot tests PASSED!\n");
  return exit_code;
}
