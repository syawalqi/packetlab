#include "pl.h"

static void on_get_snapshot_cb(PlApp *app, JsonNode *res, const char *err_code,
                               const char *err_msg, gpointer user_data) {
  if (res && JSON_NODE_HOLDS_OBJECT(res)) {
    pl_app_apply_snapshot(app, json_node_get_object(res));
  }
}

static void on_inspect_detail_cb(PlApp *app, JsonNode *res, const char *err_code,
                                 const char *err_msg, gpointer user_data) {
  if (!res || !JSON_NODE_HOLDS_OBJECT(res)) return;
  PlDeviceDetail *next = pl_parse_device_detail(json_node_get_object(res));
  if (!next) return;
  pl_detail_free(app->detail);
  app->detail = next;
  pl_sidebar_refresh_inspector(app);
}

static void on_grade_cb(PlApp *app, JsonNode *res, const char *err_code,
                        const char *err_msg, gpointer user_data) {
  if (err_msg) {
    pl_app_show_toast(app, err_msg, true);
    return;
  }
  if (!res || !JSON_NODE_HOLDS_OBJECT(res)) return;
  PlGradeResult *gr = pl_parse_grade_result(json_node_get_object(res));
  if (!gr || !app->ws) {
    pl_grade_free(gr);
    return;
  }
  pl_grade_free(app->ws->grade);
  app->ws->grade = gr;
  pl_sidebar_refresh_brief(app);
  pl_sidebar_show_tab(app, "brief");
  pl_app_refresh_header(app);
}

static gboolean toast_hide_cb(gpointer data) {
  PlApp *app = data;
  app->toast_timer_id = 0;
  if (app->toast_box) gtk_widget_set_visible(app->toast_box, FALSE);
  return G_SOURCE_REMOVE;
}

void pl_app_show_toast(PlApp *app, const char *text, bool is_error) {
  if (!app || !app->toast_box || !app->toast_label) return;
  gtk_label_set_text(GTK_LABEL(app->toast_label), text ? text : "");
  if (is_error) gtk_widget_add_css_class(app->toast_box, "pl-toast-err");
  else gtk_widget_remove_css_class(app->toast_box, "pl-toast-err");
  gtk_widget_set_visible(app->toast_box, TRUE);

  if (app->toast_timer_id) g_source_remove(app->toast_timer_id);
  app->toast_timer_id = g_timeout_add(4000, toast_hide_cb, app);
}

void pl_app_refresh_header(PlApp *app) {
  if (!app) return;

  if (app->status_pill) {
    if (app->connected && app->ws) {
      char *txt = g_strdup_printf("● Live · rev %d", app->ws->revision);
      gtk_label_set_text(GTK_LABEL(app->status_pill), txt);
      g_free(txt);
      gtk_widget_remove_css_class(app->status_pill, "pl-pill-off");
      gtk_widget_add_css_class(app->status_pill, "pl-pill-live");
    } else {
      gtk_label_set_text(GTK_LABEL(app->status_pill), "○ Connecting...");
      gtk_widget_remove_css_class(app->status_pill, "pl-pill-live");
      gtk_widget_add_css_class(app->status_pill, "pl-pill-off");
    }
  }

  if (app->lab_menu_btn) {
    const char *lab_title = (app->ws && app->ws->lab_name) ? app->ws->lab_name : "Practice Lab";
    char *lbl = g_strdup_printf("Labs: %s", lab_title);
    gtk_menu_button_set_label(GTK_MENU_BUTTON(app->lab_menu_btn), lbl);
    g_free(lbl);
  }

  if (app->btn_tool_select) {
    if (app->tool == PL_TOOL_SELECT && app->pending_add_kind < 0)
      gtk_widget_add_css_class(app->btn_tool_select, "pl-btn-active");
    else
      gtk_widget_remove_css_class(app->btn_tool_select, "pl-btn-active");
  }
  if (app->btn_tool_cable) {
    if (app->tool == PL_TOOL_CABLE)
      gtk_widget_add_css_class(app->btn_tool_cable, "pl-btn-active");
    else
      gtk_widget_remove_css_class(app->btn_tool_cable, "pl-btn-active");
  }
  if (app->btn_tool_delete) {
    if (app->tool == PL_TOOL_DELETE)
      gtk_widget_add_css_class(app->btn_tool_delete, "pl-btn-active");
    else
      gtk_widget_remove_css_class(app->btn_tool_delete, "pl-btn-active");
  }

  if (app->btn_add_router) {
    if (app->pending_add_kind == PL_DEV_ROUTER)
      gtk_widget_add_css_class(app->btn_add_router, "pl-btn-active");
    else
      gtk_widget_remove_css_class(app->btn_add_router, "pl-btn-active");
  }
  if (app->btn_add_switch) {
    if (app->pending_add_kind == PL_DEV_SWITCH)
      gtk_widget_add_css_class(app->btn_add_switch, "pl-btn-active");
    else
      gtk_widget_remove_css_class(app->btn_add_switch, "pl-btn-active");
  }
  if (app->btn_add_pc) {
    if (app->pending_add_kind == PL_DEV_PC)
      gtk_widget_add_css_class(app->btn_add_pc, "pl-btn-active");
    else
      gtk_widget_remove_css_class(app->btn_add_pc, "pl-btn-active");
  }

  if (app->btn_grade) {
    if (app->ws && app->ws->grade) {
      char *lbl = g_strdup_printf("Grade · %d%%", app->ws->grade->percentage);
      gtk_button_set_label(GTK_BUTTON(app->btn_grade), lbl);
      g_free(lbl);
      if (app->ws->grade->passed) gtk_widget_add_css_class(app->btn_grade, "pl-btn-passed");
      else gtk_widget_remove_css_class(app->btn_grade, "pl-btn-passed");
    } else {
      gtk_button_set_label(GTK_BUTTON(app->btn_grade), "Grade Lab");
      gtk_widget_remove_css_class(app->btn_grade, "pl-btn-passed");
    }
  }
}

/* ---- Lab Switcher Popover ---- */

static void on_new_blank_clicked(GtkButton *b, gpointer user_data) {
  PlApp *app = user_data;
  gtk_menu_button_popdown(GTK_MENU_BUTTON(app->lab_menu_btn));
  JsonBuilder *jb = json_builder_new();
  json_builder_begin_object(jb);
  json_builder_set_member_name(jb, "name");
  json_builder_add_string_value(jb, "New Practice Lab");
  json_builder_end_object(jb);
  JsonNode *params = json_builder_get_root(jb);
  g_object_unref(jb);
  pl_client_call(app, "create_lab", params, NULL, NULL);
}

typedef struct {
  PlApp *app;
  char *template_name;
} TemplatePickData;

static void template_pick_free(gpointer d, GClosure *c) {
  TemplatePickData *tp = d;
  g_free(tp->template_name);
  g_free(tp);
}

static void on_template_clicked(GtkButton *b, gpointer user_data) {
  TemplatePickData *tp = user_data;
  PlApp *app = tp->app;
  gtk_menu_button_popdown(GTK_MENU_BUTTON(app->lab_menu_btn));

  JsonBuilder *jb = json_builder_new();
  json_builder_begin_object(jb);
  json_builder_set_member_name(jb, "template");
  json_builder_add_string_value(jb, tp->template_name);
  json_builder_end_object(jb);
  JsonNode *params = json_builder_get_root(jb);
  g_object_unref(jb);
  pl_client_call(app, "create_lab", params, NULL, NULL);
}

static void on_open_file_chosen(GObject *src, GAsyncResult *res, gpointer user_data) {
  PlApp *app = user_data;
  GFile *f = gtk_file_dialog_open_finish(GTK_FILE_DIALOG(src), res, NULL);
  if (!f) return;
  char *path = g_file_get_path(f);
  g_object_unref(f);
  if (!path) return;

  JsonBuilder *jb = json_builder_new();
  json_builder_begin_object(jb);
  json_builder_set_member_name(jb, "path");
  json_builder_add_string_value(jb, path);
  json_builder_end_object(jb);
  JsonNode *params = json_builder_get_root(jb);
  g_object_unref(jb);
  g_free(path);
  pl_client_call(app, "open_lab", params, NULL, NULL);
}

static void on_open_lab_clicked(GtkButton *b, gpointer user_data) {
  PlApp *app = user_data;
  gtk_menu_button_popdown(GTK_MENU_BUTTON(app->lab_menu_btn));
  GtkFileDialog *dlg = gtk_file_dialog_new();
  gtk_file_dialog_set_title(dlg, "Open PacketLab File (.pktlab.json)");
  gtk_file_dialog_open(dlg, GTK_WINDOW(app->window), NULL, on_open_file_chosen, app);
  g_object_unref(dlg);
}

static void on_save_cb(PlApp *app, JsonNode *res, const char *err_code,
                       const char *err_msg, gpointer user_data) {
  if (err_msg) {
    pl_app_show_toast(app, err_msg, true);
    return;
  }
  pl_app_show_toast(app, "Lab saved", false);
}

static void on_save_file_chosen(GObject *src, GAsyncResult *res, gpointer user_data) {
  PlApp *app = user_data;
  GFile *f = gtk_file_dialog_save_finish(GTK_FILE_DIALOG(src), res, NULL);
  if (!f) return;
  char *path = g_file_get_path(f);
  g_object_unref(f);
  if (!path) return;

  JsonBuilder *jb = json_builder_new();
  json_builder_begin_object(jb);
  json_builder_set_member_name(jb, "path");
  json_builder_add_string_value(jb, path);
  json_builder_end_object(jb);
  JsonNode *params = json_builder_get_root(jb);
  g_object_unref(jb);
  g_free(path);
  pl_client_call(app, "save_lab", params, on_save_cb, NULL);
}

static void on_save_lab_clicked(GtkButton *b, gpointer user_data) {
  PlApp *app = user_data;
  gtk_menu_button_popdown(GTK_MENU_BUTTON(app->lab_menu_btn));
  if (app->ws && app->ws->file_path) {
    pl_client_call(app, "save_lab", NULL, on_save_cb, NULL);
    return;
  }
  GtkFileDialog *dlg = gtk_file_dialog_new();
  gtk_file_dialog_set_title(dlg, "Save PacketLab File");
  gtk_file_dialog_set_initial_name(dlg, "practice-lab.pktlab.json");
  gtk_file_dialog_save(dlg, GTK_WINDOW(app->window), NULL, on_save_file_chosen, app);
  g_object_unref(dlg);
}

void pl_app_refresh_lab_menu(PlApp *app) {
  if (!app || !app->lab_menu_btn) return;
  GtkWidget *pop = gtk_popover_new();
  gtk_widget_add_css_class(pop, "pl-popover");
  GtkWidget *vbox = gtk_box_new(GTK_ORIENTATION_VERTICAL, 4);

  GtkWidget *new_btn = gtk_button_new_with_label("+ New Blank Lab");
  gtk_widget_add_css_class(new_btn, "pl-btn");
  g_signal_connect(new_btn, "clicked", G_CALLBACK(on_new_blank_clicked), app);
  gtk_box_append(GTK_BOX(vbox), new_btn);

  GtkWidget *open_btn = gtk_button_new_with_label("Open .pktlab.json...");
  gtk_widget_add_css_class(open_btn, "pl-btn");
  g_signal_connect(open_btn, "clicked", G_CALLBACK(on_open_lab_clicked), app);
  gtk_box_append(GTK_BOX(vbox), open_btn);

  GtkWidget *save_btn = gtk_button_new_with_label("Save Lab...");
  gtk_widget_add_css_class(save_btn, "pl-btn");
  g_signal_connect(save_btn, "clicked", G_CALLBACK(on_save_lab_clicked), app);
  gtk_box_append(GTK_BOX(vbox), save_btn);

  if (app->ws && app->ws->saved_labs && app->ws->saved_labs->len > 0) {
    gtk_box_append(GTK_BOX(vbox), gtk_separator_new(GTK_ORIENTATION_HORIZONTAL));
    GtkWidget *hdr = gtk_label_new("STARTER LABS");
    gtk_widget_add_css_class(hdr, "pl-section-hdr");
    gtk_label_set_xalign(GTK_LABEL(hdr), 0.0f);
    gtk_box_append(GTK_BOX(vbox), hdr);

    for (guint i = 0; i < app->ws->saved_labs->len; i++) {
      PlSavedLab *sl = g_ptr_array_index(app->ws->saved_labs, i);
      GtkWidget *tbtn = gtk_button_new_with_label(sl->title ? sl->title : sl->name);
      gtk_widget_add_css_class(tbtn, "pl-btn");
      TemplatePickData *tp = g_new0(TemplatePickData, 1);
      tp->app = app;
      tp->template_name = g_strdup(sl->name);
      g_signal_connect_data(tbtn, "clicked", G_CALLBACK(on_template_clicked),
                            tp, template_pick_free, 0);
      gtk_box_append(GTK_BOX(vbox), tbtn);
    }
  }

  gtk_popover_set_child(GTK_POPOVER(pop), vbox);
  gtk_menu_button_set_popover(GTK_MENU_BUTTON(app->lab_menu_btn), pop);
}

/* ---- State Sync & Event Dispatch ---- */

void pl_app_select_device(PlApp *app, const char *device_id) {
  if (!app) return;
  g_free(app->selected_device_id);
  app->selected_device_id = device_id ? g_strdup(device_id) : NULL;
  if (!device_id) {
    pl_detail_free(app->detail);
    app->detail = NULL;
    pl_sidebar_refresh_inspector(app);
  } else {
    JsonBuilder *jb = json_builder_new();
    json_builder_begin_object(jb);
    json_builder_set_member_name(jb, "device");
    json_builder_add_string_value(jb, device_id);
    json_builder_end_object(jb);
    JsonNode *params = json_builder_get_root(jb);
    g_object_unref(jb);
    pl_client_call(app, "inspect_device", params, on_inspect_detail_cb, NULL);
    pl_sidebar_show_tab(app, "inspector");
  }
  if (app->canvas_area) gtk_widget_queue_draw(app->canvas_area);
}

void pl_app_apply_snapshot(PlApp *app, JsonObject *snap_result) {
  if (!app || !snap_result) return;
  PlWorkspace *next = pl_parse_snapshot_envelope(snap_result);
  if (!next) return;

  bool preserve_labs = (next->saved_labs->len == 0 && app->ws && app->ws->saved_labs->len > 0);
  if (preserve_labs) {
    for (guint i = 0; i < app->ws->saved_labs->len; i++) {
      PlSavedLab *old = g_ptr_array_index(app->ws->saved_labs, i);
      PlSavedLab *cp = g_new0(PlSavedLab, 1);
      cp->name = g_strdup(old->name);
      cp->path = g_strdup(old->path);
      cp->title = g_strdup(old->title);
      g_ptr_array_add(next->saved_labs, cp);
    }
  }

  bool first_load = (app->ws == NULL) ||
                    (app->ws && g_strcmp0(app->ws->session_id, next->session_id) != 0) ||
                    (app->ws && g_strcmp0(app->ws->lab_name, next->lab_name) != 0 &&
                     app->ws->devices->len != next->devices->len);

  pl_workspace_free(app->ws);
  app->ws = next;

  pl_console_sync_devices(app);
  pl_app_refresh_header(app);
  pl_app_refresh_lab_menu(app);
  pl_sidebar_refresh_brief(app);

  if (app->selected_device_id) {
    if (pl_workspace_find_device(app->ws, app->selected_device_id)) {
      JsonBuilder *jb = json_builder_new();
      json_builder_begin_object(jb);
      json_builder_set_member_name(jb, "device");
      json_builder_add_string_value(jb, app->selected_device_id);
      json_builder_end_object(jb);
      JsonNode *params = json_builder_get_root(jb);
      g_object_unref(jb);
      pl_client_call(app, "inspect_device", params, on_inspect_detail_cb, NULL);
    } else {
      g_clear_pointer(&app->selected_device_id, g_free);
      pl_detail_free(app->detail);
      app->detail = NULL;
      pl_sidebar_refresh_inspector(app);
    }
  }

  if (first_load && app->ws->devices->len > 0) {
    pl_canvas_fit_topology(app);
  } else if (app->canvas_area) {
    gtk_widget_queue_draw(app->canvas_area);
  }
}

void pl_app_handle_event(PlApp *app, const char *type, const char *actor,
                         int revision, JsonObject *payload) {
  if (!app || !type) return;
  bool from_agent = g_strcmp0(actor, "agent") == 0;

  if (g_strcmp0(type, "topology_changed") == 0 || g_strcmp0(type, "lab_updated") == 0) {
    if (payload) {
      pl_app_apply_snapshot(app, payload);
    }
    if (from_agent) {
      pl_app_show_toast(app,
                        g_strcmp0(type, "lab_updated") == 0
                            ? "Agent updated lab scenario & rubric"
                            : "Agent updated topology",
                        false);
    }
    return;
  }

  if (g_strcmp0(type, "device_config_changed") == 0) {
    if (app->ws) app->ws->revision = revision;
    pl_app_refresh_header(app);
    if (payload && json_object_has_member(payload, "device")) {
      const char *dev_id = json_object_get_string_member_with_default(payload, "deviceId", "");
      if (app->selected_device_id && g_strcmp0(app->selected_device_id, dev_id) == 0) {
        JsonObject *det_obj = json_object_get_object_member(payload, "device");
        PlDeviceDetail *det = pl_parse_device_detail(det_obj);
        if (det) {
          pl_detail_free(app->detail);
          app->detail = det;
          pl_sidebar_refresh_inspector(app);
        }
      }
    }
    /* Request snapshot so IP badges and link states update too */
    pl_client_call(app, "get_snapshot", NULL, on_get_snapshot_cb, NULL);
    /* Wait: get_snapshot callback isn't wired unless we pass one! Let's handle in small cb? */
    return;
  }

  if (g_strcmp0(type, "packet_trace") == 0) {
    pl_canvas_enqueue_trace(app, payload);
    return;
  }

  if (g_strcmp0(type, "grade_result") == 0 && payload && app->ws) {
    PlGradeResult *gr = pl_parse_grade_result(payload);
    if (gr) {
      pl_grade_free(app->ws->grade);
      app->ws->grade = gr;
      pl_sidebar_refresh_brief(app);
      pl_app_refresh_header(app);
      if (from_agent) {
        char *msg = g_strdup_printf("Agent graded lab: %d%% (%s)",
                                    gr->percentage, gr->passed ? "PASSED" : "IN PROGRESS");
        pl_app_show_toast(app, msg, false);
        g_free(msg);
      }
    }
  }
}

void pl_app_set_tool(PlApp *app, PlToolMode mode) {
  if (!app) return;
  app->tool = mode;
  app->pending_add_kind = -1;
  g_clear_pointer(&app->cable_from_dev, g_free);
  g_clear_pointer(&app->cable_from_port, g_free);
  pl_app_refresh_header(app);
  pl_canvas_update_banner(app);
  if (app->canvas_area) gtk_widget_queue_draw(app->canvas_area);
}

void pl_app_start_add_device(PlApp *app, PlDeviceKind kind) {
  if (!app) return;
  app->tool = PL_TOOL_SELECT;
  if (app->pending_add_kind == (int)kind) {
    app->pending_add_kind = -1;
  } else {
    app->pending_add_kind = (int)kind;
  }
  pl_app_refresh_header(app);
  pl_canvas_update_banner(app);
}

void pl_app_trigger_grade(PlApp *app) {
  pl_client_call(app, "grade_lab", NULL, on_grade_cb, NULL);
}

/* ---- Header & Keyboard Callbacks ---- */

static void on_tool_select(GtkButton *b, gpointer d) { pl_app_set_tool(d, PL_TOOL_SELECT); }
static void on_tool_cable(GtkButton *b, gpointer d) { pl_app_set_tool(d, PL_TOOL_CABLE); }
static void on_tool_delete(GtkButton *b, gpointer d) { pl_app_set_tool(d, PL_TOOL_DELETE); }
static void on_add_router(GtkButton *b, gpointer d) { pl_app_start_add_device(d, PL_DEV_ROUTER); }
static void on_add_switch(GtkButton *b, gpointer d) { pl_app_start_add_device(d, PL_DEV_SWITCH); }
static void on_add_pc(GtkButton *b, gpointer d) { pl_app_start_add_device(d, PL_DEV_PC); }
static void on_grade_btn(GtkButton *b, gpointer d) { pl_app_trigger_grade(d); }

static void on_toggle_sidebar(GtkToggleButton *b, gpointer user_data) {
  PlApp *app = user_data;
  if (app->sidebar_root) {
    gtk_widget_set_visible(app->sidebar_root, gtk_toggle_button_get_active(b));
  }
}

static void on_toggle_console(GtkToggleButton *b, gpointer user_data) {
  PlApp *app = user_data;
  if (!app->console_root) return;
  gboolean active = gtk_toggle_button_get_active(b);
  if (active && app->console_tabs->len == 0 && app->ws && app->ws->devices->len > 0) {
    const char *target = app->selected_device_id;
    if (!target) {
      PlDevice *first = g_ptr_array_index(app->ws->devices, 0);
      target = first->id;
    }
    pl_console_open_device(app, target);
    return;
  }
  gtk_widget_set_visible(app->console_root, active);
  if (app->ws && app->ws->devices->len > 0) {
    pl_canvas_fit_topology(app);
  }
}

static gboolean on_window_key(GtkEventControllerKey *ctrl, guint keyval, guint keycode,
                              GdkModifierType state, gpointer user_data) {
  PlApp *app = user_data;
  GtkWidget *focus = gtk_window_get_focus(GTK_WINDOW(app->window));
  if (focus && (GTK_IS_ENTRY(focus) || GTK_IS_TEXT_VIEW(focus) || GTK_IS_EDITABLE(focus))) {
    return FALSE;
  }
  if (keyval == GDK_KEY_Escape) {
    pl_app_set_tool(app, PL_TOOL_SELECT);
    return TRUE;
  }
  if (keyval == GDK_KEY_v || keyval == GDK_KEY_V) {
    pl_app_set_tool(app, PL_TOOL_SELECT);
    return TRUE;
  }
  if (keyval == GDK_KEY_c || keyval == GDK_KEY_C) {
    pl_app_set_tool(app, PL_TOOL_CABLE);
    return TRUE;
  }
  if (keyval == GDK_KEY_x || keyval == GDK_KEY_X) {
    pl_app_set_tool(app, PL_TOOL_DELETE);
    return TRUE;
  }
  if (keyval == GDK_KEY_f || keyval == GDK_KEY_F || keyval == GDK_KEY_0) {
    pl_canvas_fit_topology(app);
    return TRUE;
  }
  return FALSE;
}

static gboolean on_close_request(GtkWindow *w, gpointer user_data) {
  pl_client_disconnect((PlApp *)user_data);
  return FALSE;
}

bool pl_app_capture_png(PlApp *app, const char *png_path, GError **error) {
  if (!app || !app->window || !png_path) return false;
  int w = gtk_widget_get_width(app->window);
  int h = gtk_widget_get_height(app->window);
  if (w <= 0 || h <= 0) {
    g_set_error(error, G_IO_ERROR, G_IO_ERROR_FAILED, "Window not yet allocated (%dx%d)", w, h);
    return false;
  }
  GdkPaintable *paintable = gtk_widget_paintable_new(app->window);
  GtkSnapshot *snap = gtk_snapshot_new();
  gdk_paintable_snapshot(paintable, snap, (double)w, (double)h);
  GskRenderNode *node = gtk_snapshot_free_to_node(snap);
  g_object_unref(paintable);
  if (!node) {
    g_set_error(error, G_IO_ERROR, G_IO_ERROR_FAILED, "Empty GTK snapshot render node");
    return false;
  }
  GtkNative *native = gtk_widget_get_native(app->window);
  GskRenderer *renderer = native ? gtk_native_get_renderer(native) : NULL;
  if (!renderer) {
    gsk_render_node_unref(node);
    g_set_error(error, G_IO_ERROR, G_IO_ERROR_FAILED, "No GSK renderer on native window");
    return false;
  }
  graphene_rect_t bounds = GRAPHENE_RECT_INIT(0.0f, 0.0f, (float)w, (float)h);
  GdkTexture *tex = gsk_renderer_render_texture(renderer, node, &bounds);
  gsk_render_node_unref(node);
  if (!tex) {
    g_set_error(error, G_IO_ERROR, G_IO_ERROR_FAILED, "gsk_renderer_render_texture returned NULL");
    return false;
  }
  gboolean saved = gdk_texture_save_to_png(tex, png_path);
  g_object_unref(tex);
  if (!saved) {
    g_set_error(error, G_IO_ERROR, G_IO_ERROR_FAILED, "Failed to save PNG to %s", png_path);
    return false;
  }
  return true;
}

PlApp *pl_app_create(GtkApplication *gtk_app, const char *socket_path) {
  pl_theme_install();

  PlApp *app = g_new0(PlApp, 1);
  app->gtk_app = gtk_app;
  app->socket_path = socket_path ? g_strdup(socket_path) : pl_default_socket_path();
  app->pending_add_kind = -1;
  app->tool = PL_TOOL_SELECT;
  app->zoom = 1.0;
  app->packet_anims = g_ptr_array_new_with_free_func((GDestroyNotify)pl_packet_anim_free);

  GtkWidget *win = gtk_application_window_new(gtk_app);
  gtk_window_set_title(GTK_WINDOW(win), "PacketLab");
  gtk_window_set_default_size(GTK_WINDOW(win), 1360, 840);
  gtk_widget_set_size_request(win, 960, 620);
  gtk_widget_add_css_class(win, "packetlab-window");
  app->window = win;
  g_signal_connect(win, "close-request", G_CALLBACK(on_close_request), app);

  /* HeaderBar */
  GtkWidget *hb = gtk_header_bar_new();
  gtk_header_bar_set_show_title_buttons(GTK_HEADER_BAR(hb), TRUE);
  gtk_widget_add_css_class(hb, "packetlab-header");
  app->header_bar = hb;

  /* Left pack */
  GtkWidget *brand = gtk_label_new("PacketLab");
  gtk_widget_add_css_class(brand, "pl-brand");
  app->status_pill = gtk_label_new("○ Connecting...");
  gtk_widget_add_css_class(app->status_pill, "pl-pill");
  gtk_widget_add_css_class(app->status_pill, "pl-pill-off");
  app->lab_menu_btn = gtk_menu_button_new();
  gtk_menu_button_set_label(GTK_MENU_BUTTON(app->lab_menu_btn), "Labs");
  gtk_widget_add_css_class(app->lab_menu_btn, "pl-btn");
  gtk_header_bar_pack_start(GTK_HEADER_BAR(hb), brand);
  gtk_header_bar_pack_start(GTK_HEADER_BAR(hb), app->status_pill);
  gtk_header_bar_pack_start(GTK_HEADER_BAR(hb), app->lab_menu_btn);

  /* Center tools */
  GtkWidget *center_box = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 6);
  GtkWidget *mode_grp = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 2);
  app->btn_tool_select = gtk_button_new_with_label("Select");
  app->btn_tool_cable = gtk_button_new_with_label("Cable");
  app->btn_tool_delete = gtk_button_new_with_label("Delete");
  gtk_widget_add_css_class(app->btn_tool_select, "pl-btn");
  gtk_widget_add_css_class(app->btn_tool_cable, "pl-btn");
  gtk_widget_add_css_class(app->btn_tool_delete, "pl-btn");
  gtk_widget_add_css_class(app->btn_tool_delete, "pl-btn-danger");
  g_signal_connect(app->btn_tool_select, "clicked", G_CALLBACK(on_tool_select), app);
  g_signal_connect(app->btn_tool_cable, "clicked", G_CALLBACK(on_tool_cable), app);
  g_signal_connect(app->btn_tool_delete, "clicked", G_CALLBACK(on_tool_delete), app);
  gtk_box_append(GTK_BOX(mode_grp), app->btn_tool_select);
  gtk_box_append(GTK_BOX(mode_grp), app->btn_tool_cable);
  gtk_box_append(GTK_BOX(mode_grp), app->btn_tool_delete);

  GtkWidget *add_grp = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 3);
  app->btn_add_router = gtk_button_new_with_label("+ Router");
  app->btn_add_switch = gtk_button_new_with_label("+ Switch");
  app->btn_add_pc = gtk_button_new_with_label("+ PC");
  gtk_widget_add_css_class(app->btn_add_router, "pl-btn");
  gtk_widget_add_css_class(app->btn_add_switch, "pl-btn");
  gtk_widget_add_css_class(app->btn_add_pc, "pl-btn");
  g_signal_connect(app->btn_add_router, "clicked", G_CALLBACK(on_add_router), app);
  g_signal_connect(app->btn_add_switch, "clicked", G_CALLBACK(on_add_switch), app);
  g_signal_connect(app->btn_add_pc, "clicked", G_CALLBACK(on_add_pc), app);
  gtk_box_append(GTK_BOX(add_grp), app->btn_add_router);
  gtk_box_append(GTK_BOX(add_grp), app->btn_add_switch);
  gtk_box_append(GTK_BOX(add_grp), app->btn_add_pc);

  gtk_box_append(GTK_BOX(center_box), mode_grp);
  gtk_box_append(GTK_BOX(center_box), gtk_separator_new(GTK_ORIENTATION_VERTICAL));
  gtk_box_append(GTK_BOX(center_box), add_grp);
  gtk_header_bar_set_title_widget(GTK_HEADER_BAR(hb), center_box);

  /* Right pack */
  app->btn_grade = gtk_button_new_with_label("Grade Lab");
  gtk_widget_add_css_class(app->btn_grade, "pl-btn-primary");
  g_signal_connect(app->btn_grade, "clicked", G_CALLBACK(on_grade_btn), app);

  app->btn_toggle_console = gtk_toggle_button_new_with_label("Console");
  gtk_widget_add_css_class(app->btn_toggle_console, "pl-btn");
  gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->btn_toggle_console), FALSE);
  g_signal_connect(app->btn_toggle_console, "toggled", G_CALLBACK(on_toggle_console), app);

  app->btn_toggle_sidebar = gtk_toggle_button_new_with_label("Inspector");
  gtk_widget_add_css_class(app->btn_toggle_sidebar, "pl-btn");
  gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->btn_toggle_sidebar), TRUE);
  g_signal_connect(app->btn_toggle_sidebar, "toggled", G_CALLBACK(on_toggle_sidebar), app);

  gtk_header_bar_pack_end(GTK_HEADER_BAR(hb), app->btn_grade);
  gtk_header_bar_pack_end(GTK_HEADER_BAR(hb), app->btn_toggle_console);
  gtk_header_bar_pack_end(GTK_HEADER_BAR(hb), app->btn_toggle_sidebar);

  gtk_window_set_titlebar(GTK_WINDOW(win), hb);

  /* Main split layout: horizontal paned (left = v_paned [canvas | console], right = sidebar) */
  GtkWidget *h_paned = gtk_paned_new(GTK_ORIENTATION_HORIZONTAL);
  gtk_paned_set_resize_end_child(GTK_PANED(h_paned), FALSE);
  gtk_paned_set_shrink_end_child(GTK_PANED(h_paned), FALSE);
  gtk_paned_set_position(GTK_PANED(h_paned), 980);
  app->h_paned = h_paned;

  GtkWidget *v_paned = gtk_paned_new(GTK_ORIENTATION_VERTICAL);
  gtk_paned_set_resize_end_child(GTK_PANED(v_paned), FALSE);
  gtk_paned_set_shrink_end_child(GTK_PANED(v_paned), FALSE);
  gtk_paned_set_position(GTK_PANED(v_paned), 560);
  app->v_paned = v_paned;

  GtkWidget *canvas = pl_canvas_create(app);
  GtkWidget *console = pl_console_create(app);
  GtkWidget *sidebar = pl_sidebar_create(app);

  gtk_paned_set_start_child(GTK_PANED(v_paned), canvas);
  gtk_paned_set_end_child(GTK_PANED(v_paned), console);
  gtk_paned_set_start_child(GTK_PANED(h_paned), v_paned);
  gtk_paned_set_end_child(GTK_PANED(h_paned), sidebar);

  gtk_window_set_child(GTK_WINDOW(win), h_paned);

  GtkEventController *key = gtk_event_controller_key_new();
  g_signal_connect(key, "key-pressed", G_CALLBACK(on_window_key), app);
  gtk_widget_add_controller(win, key);

  pl_app_refresh_header(app);
  pl_app_refresh_lab_menu(app);
  return app;
}

void pl_app_destroy(PlApp *app) {
  if (!app) return;
  pl_client_disconnect(app);
  if (app->toast_timer_id) {
    g_source_remove(app->toast_timer_id);
    app->toast_timer_id = 0;
  }
  if (app->anim_tick_id && app->canvas_area) {
    gtk_widget_remove_tick_callback(app->canvas_area, app->anim_tick_id);
    app->anim_tick_id = 0;
  }
  g_clear_pointer(&app->socket_path, g_free);
  g_clear_pointer(&app->selected_device_id, g_free);
  g_clear_pointer(&app->hover_device_id, g_free);
  g_clear_pointer(&app->dragging_device_id, g_free);
  g_clear_pointer(&app->cable_from_dev, g_free);
  g_clear_pointer(&app->cable_from_port, g_free);
  g_clear_pointer(&app->active_console_id, g_free);
  if (app->console_tabs) g_ptr_array_unref(app->console_tabs);
  if (app->packet_anims) g_ptr_array_unref(app->packet_anims);
  pl_workspace_free(app->ws);
  pl_detail_free(app->detail);
  g_free(app);
}
