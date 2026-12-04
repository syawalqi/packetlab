#pragma once

#include <gio/gio.h>
#include <gio/gunixsocketaddress.h>
#include <gtk/gtk.h>
#include <json-glib/json-glib.h>
#include <stdbool.h>
#include <stdint.h>

typedef enum {
  PL_DEV_ROUTER = 0,
  PL_DEV_SWITCH = 1,
  PL_DEV_PC = 2,
} PlDeviceKind;

typedef enum {
  PL_TOOL_SELECT = 0,
  PL_TOOL_CABLE = 1,
  PL_TOOL_DELETE = 2,
} PlToolMode;

typedef struct {
  char *name;
  char *mac;
  bool admin_up;
  bool status_up;
  bool proto_up;
  char *status_str;
  char *proto_str;
  char *ip;
  char *mask;
  char *sp_mode;       /* NULL, "access", or "trunk" */
  int sp_access_vlan;
  char *sp_trunk_vlans;
  bool has_subifs;
  int subif_count;
} PlPortInfo;

typedef struct {
  char *name;
  bool status_up;
  bool proto_up;
  int dot1q_vlan;
  char *ip;
  char *mask;
} PlSubifInfo;

typedef struct {
  char *id;
  char *name;
  PlDeviceKind kind;
  double x;
  double y;
  char *ip_badge;
  GPtrArray *ports; /* PlPortInfo* */
} PlDevice;

typedef struct {
  char *id;
  char *a_dev;
  char *a_port;
  char *b_dev;
  char *b_port;
  bool a_up;
  bool b_up;
} PlLink;

typedef struct {
  char *id;
  char *description;
  bool passed;
  int points;
  int earned;
  char *evidence;
} PlCheckResult;

typedef struct {
  bool passed;
  int score;
  int max_score;
  int percentage;
  int source_revision;
  bool isolated;
  GPtrArray *checks; /* PlCheckResult* */
} PlGradeResult;

typedef struct {
  char *title;
  char *description;
  GPtrArray *objectives; /* char* */
  GPtrArray *hints;      /* char* */
} PlLabTask;

typedef struct {
  char *name;
  char *path;
  char *title;
} PlSavedLab;

typedef struct {
  char *key;
  char *protocol;
  char *from_dev;
  char *to_dev;
  int vlan_id;
  int64_t start_us;
  int64_t duration_us;
} PlPacketAnim;

typedef struct {
  char *id;
  char *name;
  PlDeviceKind kind;
  int revision;
  char *default_gw;
  char *running_config;
  GPtrArray *ports;       /* PlPortInfo* */
  GPtrArray *subifs;      /* PlSubifInfo* */
  GPtrArray *vlans;       /* char* formatted rows */
  GPtrArray *mac_rows;    /* char* */
  GPtrArray *rib_rows;    /* char* */
  GPtrArray *ospf_rows;   /* char* */
  GPtrArray *dhcp_rows;   /* char* */
  GPtrArray *arp_rows;    /* char* */
} PlDeviceDetail;

typedef struct {
  char *session_id;
  char *lab_name;
  char *file_path;
  int revision;
  bool dirty;
  GPtrArray *devices;    /* PlDevice* */
  GPtrArray *links;      /* PlLink* */
  PlLabTask *lab_task;   /* nullable */
  PlGradeResult *grade;  /* nullable */
  GPtrArray *saved_labs; /* PlSavedLab* */
} PlWorkspace;

typedef struct _PlApp PlApp;

typedef void (*PlRpcCallback)(PlApp *app, JsonNode *result, const char *err_code,
                              const char *err_msg, gpointer user_data);

struct _PlApp {
  GtkApplication *gtk_app;
  GtkWidget *window;
  GtkWidget *header_bar;

  /* Header widgets */
  GtkWidget *status_pill;
  GtkWidget *lab_menu_btn;
  GtkWidget *btn_tool_select;
  GtkWidget *btn_tool_cable;
  GtkWidget *btn_tool_delete;
  GtkWidget *btn_add_router;
  GtkWidget *btn_add_switch;
  GtkWidget *btn_add_pc;
  GtkWidget *btn_toggle_sidebar;
  GtkWidget *btn_toggle_console;
  GtkWidget *btn_grade;

  /* Layout paneds & views */
  GtkWidget *h_paned;
  GtkWidget *v_paned;
  GtkWidget *canvas_area;
  GtkWidget *canvas_banner;
  GtkWidget *zoom_label;
  GtkWidget *btn_zoom_in;
  GtkWidget *btn_zoom_out;
  GtkWidget *btn_zoom_fit;
  GtkWidget *toast_box;
  GtkWidget *toast_label;
  guint toast_timer_id;

  /* Sidebar widgets */
  GtkWidget *sidebar_root;
  GtkWidget *sidebar_stack;
  GtkWidget *sidebar_switcher;
  GtkWidget *brief_container;
  GtkWidget *inspector_container;
  GtkWidget *hints_expander;

  /* Console widgets */
  GtkWidget *console_root;
  GtkWidget *console_tab_bar;
  GtkWidget *console_stack;
  GPtrArray *console_tabs; /* PlConsoleTab* */
  char *active_console_id;

  /* Canvas interaction state */
  PlToolMode tool;
  int pending_add_kind; /* -1 = none, else PlDeviceKind */
  double pan_x;
  double pan_y;
  double zoom;
  char *selected_device_id;
  char *hover_device_id;
  char *dragging_device_id;
  double drag_offset_x;
  double drag_offset_y;
  double drag_cur_x;
  double drag_cur_y;
  bool is_panning;
  double pan_start_x;
  double pan_start_y;
  double pan_orig_x;
  double pan_orig_y;
  char *cable_from_dev;
  char *cable_from_port;
  GtkWidget *active_popover;

  /* Packet animations */
  GPtrArray *packet_anims; /* PlPacketAnim* */
  guint anim_tick_id;

  /* Network & model state */
  char *socket_path;
  bool connected;
  bool shutting_down;
  GSocketConnection *sub_conn;
  GDataInputStream *sub_reader;
  guint reconnect_timer_id;
  PlWorkspace *ws;
  PlDeviceDetail *detail;
};

/* theme.c */
void pl_theme_install(void);

/* model.c */
const char *pl_device_kind_str(PlDeviceKind kind);
PlDeviceKind pl_device_kind_parse(const char *s);
char *pl_short_port(const char *name);
void pl_workspace_free(PlWorkspace *ws);
void pl_detail_free(PlDeviceDetail *d);
void pl_grade_free(PlGradeResult *g);
void pl_packet_anim_free(PlPacketAnim *a);

PlWorkspace *pl_parse_snapshot_envelope(JsonObject *obj);
PlDeviceDetail *pl_parse_device_detail(JsonObject *obj);
PlGradeResult *pl_parse_grade_result(JsonObject *obj);
void pl_parse_packet_trace_into(JsonObject *obj, GPtrArray *anims_out);

PlDevice *pl_workspace_find_device(PlWorkspace *ws, const char *id_or_name);
void pl_world_to_screen(double pan_x, double pan_y, double zoom, double wx, double wy,
                        double *sx, double *sy);
void pl_screen_to_world(double pan_x, double pan_y, double zoom, double sx, double sy,
                        double *wx, double *wy);
PlDevice *pl_hit_test_device(PlWorkspace *ws, double wx, double wy, const char *drag_id,
                              double drag_x, double drag_y);
PlLink *pl_hit_test_link(PlWorkspace *ws, double wx, double wy, double max_dist);
void pl_compute_fit_transform(PlWorkspace *ws, double width, double height,
                              double *pan_x, double *pan_y, double *zoom);

/* client.c */
char *pl_default_socket_path(void);
bool pl_client_ensure_daemon(const char *socket_path, GError **error);
void pl_client_connect_subscribe(PlApp *app);
void pl_client_disconnect(PlApp *app);
void pl_client_call(PlApp *app, const char *method, JsonNode *params_node,
                    PlRpcCallback cb, gpointer user_data);

/* canvas.c */
GtkWidget *pl_canvas_create(PlApp *app);
void pl_canvas_fit_topology(PlApp *app);
void pl_canvas_set_zoom(PlApp *app, double next_zoom);
void pl_canvas_enqueue_trace(PlApp *app, JsonObject *payload);
void pl_canvas_update_banner(PlApp *app);

/* console.c */
GtkWidget *pl_console_create(PlApp *app);
void pl_console_open_device(PlApp *app, const char *device_id);
void pl_console_close_device(PlApp *app, const char *device_id);
void pl_console_sync_devices(PlApp *app);
void pl_console_send_command(PlApp *app, const char *device_id, const char *cmd);
const char *pl_console_get_text(PlApp *app, const char *device_id);
const char *pl_console_get_prompt(PlApp *app, const char *device_id);

/* sidebar.c */
GtkWidget *pl_sidebar_create(PlApp *app);
void pl_sidebar_refresh_brief(PlApp *app);
void pl_sidebar_refresh_inspector(PlApp *app);
void pl_sidebar_show_tab(PlApp *app, const char *name);

/* window.c */
PlApp *pl_app_create(GtkApplication *gtk_app, const char *socket_path);
void pl_app_destroy(PlApp *app);
void pl_app_show_toast(PlApp *app, const char *text, bool is_error);
void pl_app_set_tool(PlApp *app, PlToolMode mode);
void pl_app_start_add_device(PlApp *app, PlDeviceKind kind);
void pl_app_select_device(PlApp *app, const char *device_id);
void pl_app_refresh_header(PlApp *app);
void pl_app_refresh_lab_menu(PlApp *app);
void pl_app_handle_event(PlApp *app, const char *type, const char *actor,
                         int revision, JsonObject *payload);
void pl_app_apply_snapshot(PlApp *app, JsonObject *snap_result);
void pl_app_trigger_grade(PlApp *app);
bool pl_app_capture_png(PlApp *app, const char *png_path, GError **error);
