#include "pl.h"
#include <math.h>
#include <pango/pangocairo.h>

static void get_device_draw_pos(PlApp *app, PlDevice *d, double *ox, double *oy) {
  if (app->dragging_device_id && g_strcmp0(app->dragging_device_id, d->id) == 0) {
    *ox = app->drag_cur_x;
    *oy = app->drag_cur_y;
  } else {
    *ox = d->x;
    *oy = d->y;
  }
}

static void draw_rounded_rect(cairo_t *cr, double x, double y, double w, double h, double r) {
  double deg = G_PI / 180.0;
  cairo_new_sub_path(cr);
  cairo_arc(cr, x + w - r, y + r, r, -90 * deg, 0 * deg);
  cairo_arc(cr, x + w - r, y + h - r, r, 0 * deg, 90 * deg);
  cairo_arc(cr, x + r, y + h - r, r, 90 * deg, 180 * deg);
  cairo_arc(cr, x + r, y + r, r, 180 * deg, 270 * deg);
  cairo_close_path(cr);
}

static void draw_pango_text(cairo_t *cr, const char *text, double cx, double cy,
                            const char *font_desc_str, double r, double g, double b,
                            double alpha, bool center_y) {
  if (!text || !*text) return;
  PangoLayout *layout = pango_cairo_create_layout(cr);
  PangoFontDescription *desc = pango_font_description_from_string(font_desc_str);
  pango_layout_set_font_description(layout, desc);
  pango_layout_set_text(layout, text, -1);
  int pw = 0, ph = 0;
  pango_layout_get_pixel_size(layout, &pw, &ph);
  cairo_set_source_rgba(cr, r, g, b, alpha);
  cairo_move_to(cr, cx - pw * 0.5, center_y ? (cy - ph * 0.5) : cy);
  pango_cairo_show_layout(cr, layout);
  pango_font_description_free(desc);
  g_object_unref(layout);
}

static void draw_router_icon(cairo_t *cr, double cx, double cy) {
  cairo_arc(cr, cx, cy, 16, 0, 2 * G_PI);
  cairo_set_source_rgb(cr, 0.09, 0.145, 0.33);
  cairo_fill_preserve(cr);
  cairo_set_source_rgb(cr, 0.22, 0.74, 0.97);
  cairo_set_line_width(cr, 2.0);
  cairo_stroke(cr);

  /* Cross arrows */
  cairo_set_source_rgb(cr, 0.73, 0.90, 0.99);
  cairo_set_line_width(cr, 1.6);
  cairo_set_line_cap(cr, CAIRO_LINE_CAP_ROUND);
  cairo_move_to(cr, cx, cy - 10);
  cairo_line_to(cr, cx, cy - 3);
  cairo_move_to(cr, cx, cy + 3);
  cairo_line_to(cr, cx, cy + 10);
  cairo_move_to(cr, cx - 10, cy);
  cairo_line_to(cr, cx - 3, cy);
  cairo_move_to(cr, cx + 3, cy);
  cairo_line_to(cr, cx + 10, cy);
  cairo_stroke(cr);
}

static void draw_switch_icon(cairo_t *cr, double cx, double cy) {
  draw_rounded_rect(cr, cx - 19, cy - 13, 38, 26, 5);
  cairo_set_source_rgb(cr, 0.075, 0.165, 0.14);
  cairo_fill_preserve(cr);
  cairo_set_source_rgb(cr, 0.20, 0.83, 0.60);
  cairo_set_line_width(cr, 2.0);
  cairo_stroke(cr);

  cairo_set_source_rgb(cr, 0.65, 0.95, 0.82);
  cairo_set_line_width(cr, 1.6);
  cairo_set_line_cap(cr, CAIRO_LINE_CAP_ROUND);
  /* Top arrow right */
  cairo_move_to(cr, cx - 11, cy - 4);
  cairo_line_to(cr, cx + 11, cy - 4);
  cairo_move_to(cr, cx + 7, cy - 7);
  cairo_line_to(cr, cx + 11, cy - 4);
  cairo_line_to(cr, cx + 7, cy - 1);
  /* Bottom arrow left */
  cairo_move_to(cr, cx + 11, cy + 4);
  cairo_line_to(cr, cx - 11, cy + 4);
  cairo_move_to(cr, cx - 7, cy + 1);
  cairo_line_to(cr, cx - 11, cy + 4);
  cairo_line_to(cr, cx - 7, cy + 7);
  cairo_stroke(cr);
}

static void draw_pc_icon(cairo_t *cr, double cx, double cy) {
  draw_rounded_rect(cr, cx - 14, cy - 14, 28, 20, 3);
  cairo_set_source_rgb(cr, 0.118, 0.106, 0.294);
  cairo_fill_preserve(cr);
  cairo_set_source_rgb(cr, 0.655, 0.545, 0.980);
  cairo_set_line_width(cr, 2.0);
  cairo_stroke(cr);

  draw_rounded_rect(cr, cx - 10, cy - 10, 20, 12, 1.5);
  cairo_set_source_rgb(cr, 0.192, 0.180, 0.506);
  cairo_fill(cr);

  cairo_set_source_rgb(cr, 0.769, 0.710, 0.992);
  cairo_set_line_width(cr, 1.8);
  cairo_move_to(cr, cx, cy + 6);
  cairo_line_to(cr, cx, cy + 11);
  cairo_move_to(cr, cx - 9, cy + 11);
  cairo_line_to(cr, cx + 9, cy + 11);
  cairo_stroke(cr);
}

static void protocol_rgb(const char *proto, double *r, double *g, double *b) {
  if (g_strcmp0(proto, "ARP") == 0) {
    *r = 0.96; *g = 0.62; *b = 0.04;
  } else if (g_strcmp0(proto, "DHCP") == 0) {
    *r = 0.65; *g = 0.55; *b = 0.98;
  } else if (g_strcmp0(proto, "OSPF") == 0) {
    *r = 0.20; *g = 0.83; *b = 0.60;
  } else {
    *r = 0.22; *g = 0.74; *b = 0.97;
  }
}

static double ray_exit_dist(double ux, double uy, double hw, double hh_top, double hh_bot) {
  double tx = fabs(ux) > 1e-4 ? hw / fabs(ux) : 1e9;
  double hh = uy >= 0.0 ? hh_bot : hh_top;
  double ty = fabs(uy) > 1e-4 ? hh / fabs(uy) : 1e9;
  return fmin(tx, ty);
}

static void draw_port_pill(cairo_t *cr, const char *text, double cx, double cy) {
  if (!text || !*text) return;
  PangoLayout *layout = pango_cairo_create_layout(cr);
  PangoFontDescription *desc = pango_font_description_from_string("Monospace 7.5");
  pango_layout_set_font_description(layout, desc);
  pango_layout_set_text(layout, text, -1);
  int pw = 0, ph = 0;
  pango_layout_get_pixel_size(layout, &pw, &ph);

  draw_rounded_rect(cr, cx - pw * 0.5 - 3.0, cy - ph * 0.5 - 1.5, pw + 6.0, ph + 3.0, 3.0);
  cairo_set_source_rgba(cr, 0.043, 0.059, 0.090, 0.88);
  cairo_fill(cr);

  cairo_set_source_rgba(cr, 0.72, 0.78, 0.86, 0.96);
  cairo_move_to(cr, cx - pw * 0.5, cy - ph * 0.5);
  pango_cairo_show_layout(cr, layout);
  pango_font_description_free(desc);
  g_object_unref(layout);
}

static void on_canvas_draw(GtkDrawingArea *area, cairo_t *cr, int width, int height,
                           gpointer user_data) {
  PlApp *app = user_data;

  /* Background */
  cairo_set_source_rgb(cr, 0.043, 0.059, 0.090); /* #0b0f17 */
  cairo_paint(cr);

  /* Dot grid */
  double step = 24.0 * app->zoom;
  if (step >= 8.0) {
    double ox = fmod(app->pan_x, step);
    double oy = fmod(app->pan_y, step);
    if (ox < 0) ox += step;
    if (oy < 0) oy += step;
    cairo_set_source_rgba(cr, 0.20, 0.26, 0.36, 0.55);
    for (double gx = ox; gx < width; gx += step) {
      for (double gy = oy; gy < height; gy += step) {
        cairo_rectangle(cr, gx - 0.8, gy - 0.8, 1.6, 1.6);
      }
    }
    cairo_fill(cr);
  }

  if (!app->ws) return;

  cairo_save(cr);
  cairo_translate(cr, app->pan_x, app->pan_y);
  cairo_scale(cr, app->zoom, app->zoom);

  /* 1. Draw cables & L1/L2 LEDs */
  for (guint i = 0; i < app->ws->links->len; i++) {
    PlLink *link = g_ptr_array_index(app->ws->links, i);
    PlDevice *a = pl_workspace_find_device(app->ws, link->a_dev);
    PlDevice *b = pl_workspace_find_device(app->ws, link->b_dev);
    if (!a || !b) continue;

    double ax, ay, bx, by;
    get_device_draw_pos(app, a, &ax, &ay);
    get_device_draw_pos(app, b, &bx, &by);

    bool both_up = link->a_up && link->b_up;
    if (both_up) {
      cairo_set_source_rgb(cr, 0.22, 0.28, 0.38);
      cairo_set_line_width(cr, 2.6);
    } else {
      const double dashes[] = {6.0, 4.0};
      cairo_set_dash(cr, dashes, 2, 0.0);
      cairo_set_source_rgb(cr, 0.45, 0.14, 0.14);
      cairo_set_line_width(cr, 2.4);
    }
    cairo_move_to(cr, ax, ay);
    cairo_line_to(cr, bx, by);
    cairo_stroke(cr);
    cairo_set_dash(cr, NULL, 0, 0.0);

    /* Compute exact exit points outside each device card's bounds */
    double dx = bx - ax, dy = by - ay;
    double len = hypot(dx, dy);
    double ux = len > 1.0 ? dx / len : 1.0;
    double uy = len > 1.0 ? dy / len : 0.0;

    double a_bot = (a->ip_badge && *a->ip_badge) ? 50.0 : 34.0;
    double b_bot = (b->ip_badge && *b->ip_badge) ? 50.0 : 34.0;
    double exit_a = ray_exit_dist(ux, uy, 44.0, 34.0, a_bot);
    double exit_b = ray_exit_dist(-ux, -uy, 44.0, 34.0, b_bot);
    double clear_len = len - exit_a - exit_b;

    double led_offset = clear_len > 30.0 ? 8.0 : fmax(2.0, clear_len * 0.2);
    double led_ax = ax + ux * (exit_a + led_offset);
    double led_ay = ay + uy * (exit_a + led_offset);
    double led_bx = bx - ux * (exit_b + led_offset);
    double led_by = by - uy * (exit_b + led_offset);

    cairo_arc(cr, led_ax, led_ay, 4.5, 0, 2 * G_PI);
    if (link->a_up) cairo_set_source_rgb(cr, 0.133, 0.773, 0.369);
    else cairo_set_source_rgb(cr, 0.937, 0.267, 0.267);
    cairo_fill_preserve(cr);
    cairo_set_source_rgb(cr, 0.043, 0.059, 0.090);
    cairo_set_line_width(cr, 1.4);
    cairo_stroke(cr);

    cairo_arc(cr, led_bx, led_by, 4.5, 0, 2 * G_PI);
    if (link->b_up) cairo_set_source_rgb(cr, 0.133, 0.773, 0.369);
    else cairo_set_source_rgb(cr, 0.937, 0.267, 0.267);
    cairo_fill_preserve(cr);
    cairo_set_source_rgb(cr, 0.043, 0.059, 0.090);
    cairo_set_line_width(cr, 1.4);
    cairo_stroke(cr);

    /* Port labels placed just outside LEDs with dark pill backing */
    double nx = -uy;
    double ny = ux;
    if (ny > 0) {
      nx = -nx;
      ny = -ny;
    }
    double lbl_push = clear_len > 64.0 ? 22.0 : 12.0;
    double side_push = (fabs(ux) < 0.35) ? 20.0 : 11.0;

    char *sa = pl_short_port(link->a_port);
    char *sb = pl_short_port(link->b_port);
    draw_port_pill(cr, sa, ax + ux * (exit_a + lbl_push) + nx * side_push,
                   ay + uy * (exit_a + lbl_push) + ny * side_push);
    draw_port_pill(cr, sb, bx - ux * (exit_b + lbl_push) + nx * side_push,
                   by - uy * (exit_b + lbl_push) + ny * side_push);
    g_free(sa);
    g_free(sb);
  }

  /* 2. Draw devices */
  for (guint i = 0; i < app->ws->devices->len; i++) {
    PlDevice *d = g_ptr_array_index(app->ws->devices, i);
    double x, y;
    get_device_draw_pos(app, d, &x, &y);

    bool is_sel = app->selected_device_id && g_strcmp0(app->selected_device_id, d->id) == 0;
    bool is_hover = app->hover_device_id && g_strcmp0(app->hover_device_id, d->id) == 0;
    bool is_cable_src = app->cable_from_dev && g_strcmp0(app->cable_from_dev, d->id) == 0;

    double card_h = (d->ip_badge && *d->ip_badge) ? 84.0 : 68.0;
    draw_rounded_rect(cr, x - 44.0, y - 34.0, 88.0, card_h, 10.0);
    if (is_sel) {
      cairo_set_source_rgba(cr, 0.22, 0.74, 0.97, 0.16);
    } else if (is_cable_src) {
      cairo_set_source_rgba(cr, 0.13, 0.77, 0.37, 0.16);
    } else if (is_hover) {
      cairo_set_source_rgba(cr, 0.12, 0.16, 0.24, 0.94);
    } else {
      cairo_set_source_rgba(cr, 0.067, 0.094, 0.153, 0.92);
    }
    cairo_fill_preserve(cr);

    if (is_cable_src) {
      cairo_set_source_rgb(cr, 0.133, 0.773, 0.369);
      cairo_set_line_width(cr, 2.0);
    } else if (is_sel) {
      cairo_set_source_rgb(cr, 0.22, 0.74, 0.97);
      cairo_set_line_width(cr, 2.0);
    } else if (is_hover) {
      cairo_set_source_rgb(cr, 0.30, 0.40, 0.56);
      cairo_set_line_width(cr, 1.5);
    } else {
      cairo_set_source_rgb(cr, 0.141, 0.188, 0.271);
      cairo_set_line_width(cr, 1.2);
    }
    cairo_stroke(cr);

    if (d->kind == PL_DEV_ROUTER) draw_router_icon(cr, x, y - 8.0);
    else if (d->kind == PL_DEV_SWITCH) draw_switch_icon(cr, x, y - 8.0);
    else draw_pc_icon(cr, x, y - 8.0);

    draw_pango_text(cr, d->name, x, y + 18.0, "Sans Bold 9", 0.97, 0.98, 0.99, 1.0, false);

    if (d->ip_badge && *d->ip_badge) {
      draw_rounded_rect(cr, x - 38.0, y + 32.0, 76.0, 14.0, 4.0);
      cairo_set_source_rgb(cr, 0.043, 0.059, 0.090);
      cairo_fill(cr);
      draw_pango_text(cr, d->ip_badge, x, y + 39.0, "Monospace 7.5", 0.58, 0.64, 0.72, 1.0, true);
    }
  }

  /* 3. Draw active packet animations */
  int64_t now = g_get_monotonic_time();
  for (guint i = 0; i < app->packet_anims->len; i++) {
    PlPacketAnim *a = g_ptr_array_index(app->packet_anims, i);
    double t = (double)(now - a->start_us) / (double)a->duration_us;
    if (t < 0.0 || t > 1.0) continue;
    PlDevice *from = pl_workspace_find_device(app->ws, a->from_dev);
    PlDevice *to = pl_workspace_find_device(app->ws, a->to_dev);
    if (!from || !to) continue;

    double px = from->x + (to->x - from->x) * t;
    double py = from->y + (to->y - from->y) * t;
    double r, g, b;
    protocol_rgb(a->protocol, &r, &g, &b);

    cairo_arc(cr, px, py, 7.0, 0, 2 * G_PI);
    cairo_set_source_rgb(cr, r, g, b);
    cairo_fill_preserve(cr);
    cairo_set_source_rgb(cr, 0.043, 0.059, 0.090);
    cairo_set_line_width(cr, 1.8);
    cairo_stroke(cr);

    char *lbl = a->vlan_id > 0
                    ? g_strdup_printf("%s·V%d", a->protocol, a->vlan_id)
                    : g_strdup(a->protocol);
    draw_pango_text(cr, lbl, px, py - 14.0, "Monospace Bold 8", r, g, b, 1.0, true);
    g_free(lbl);
  }

  cairo_restore(cr);
}

static gboolean on_anim_tick(GtkWidget *widget, GdkFrameClock *clock, gpointer user_data) {
  PlApp *app = user_data;
  int64_t now = g_get_monotonic_time();
  for (int i = (int)app->packet_anims->len - 1; i >= 0; i--) {
    PlPacketAnim *a = g_ptr_array_index(app->packet_anims, (guint)i);
    if (now > a->start_us + a->duration_us) {
      g_ptr_array_remove_index(app->packet_anims, (guint)i);
    }
  }
  gtk_widget_queue_draw(app->canvas_area);

  if (app->packet_anims->len == 0) {
    app->anim_tick_id = 0;
    return G_SOURCE_REMOVE;
  }
  return G_SOURCE_CONTINUE;
}

void pl_canvas_enqueue_trace(PlApp *app, JsonObject *payload) {
  if (!app || !payload) return;
  pl_parse_packet_trace_into(payload, app->packet_anims);
  if (app->packet_anims->len > 0 && app->anim_tick_id == 0 && app->canvas_area) {
    app->anim_tick_id = gtk_widget_add_tick_callback(app->canvas_area, on_anim_tick, app, NULL);
  }
}

/* ---- Port Picker & Device Context Popover ---- */

static void dismiss_popover(PlApp *app) {
  if (app->active_popover) {
    gtk_popover_popdown(GTK_POPOVER(app->active_popover));
    gtk_widget_unparent(app->active_popover);
    app->active_popover = NULL;
  }
}

static bool is_port_occupied(PlWorkspace *ws, const char *dev_id, const char *port_name) {
  if (!ws) return false;
  for (guint i = 0; i < ws->links->len; i++) {
    PlLink *l = g_ptr_array_index(ws->links, i);
    if ((g_strcmp0(l->a_dev, dev_id) == 0 && g_strcmp0(l->a_port, port_name) == 0) ||
        (g_strcmp0(l->b_dev, dev_id) == 0 && g_strcmp0(l->b_port, port_name) == 0)) {
      return true;
    }
  }
  return false;
}

typedef struct {
  PlApp *app;
  char *dev_id;
  char *port_name;
} PortPickData;

static void port_pick_free(gpointer d, GClosure *c) {
  PortPickData *p = d;
  g_free(p->dev_id);
  g_free(p->port_name);
  g_free(p);
}

static void on_port_btn_clicked(GtkButton *btn, gpointer user_data) {
  PortPickData *pd = user_data;
  PlApp *app = pd->app;

  if (!app->cable_from_dev || !app->cable_from_port) {
    g_free(app->cable_from_dev);
    g_free(app->cable_from_port);
    app->cable_from_dev = g_strdup(pd->dev_id);
    app->cable_from_port = g_strdup(pd->port_name);
    dismiss_popover(app);
    pl_canvas_update_banner(app);
    gtk_widget_queue_draw(app->canvas_area);
  } else {
    JsonBuilder *b = json_builder_new();
    json_builder_begin_object(b);
    json_builder_set_member_name(b, "ops");
    json_builder_begin_array(b);
    json_builder_begin_object(b);
    json_builder_set_member_name(b, "op");
    json_builder_add_string_value(b, "connect");
    json_builder_set_member_name(b, "fromDevice");
    json_builder_add_string_value(b, app->cable_from_dev);
    json_builder_set_member_name(b, "fromPort");
    json_builder_add_string_value(b, app->cable_from_port);
    json_builder_set_member_name(b, "toDevice");
    json_builder_add_string_value(b, pd->dev_id);
    json_builder_set_member_name(b, "toPort");
    json_builder_add_string_value(b, pd->port_name);
    json_builder_end_object(b);
    json_builder_end_array(b);
    json_builder_end_object(b);
    JsonNode *params = json_builder_get_root(b);
    g_object_unref(b);

    g_clear_pointer(&app->cable_from_dev, g_free);
    g_clear_pointer(&app->cable_from_port, g_free);
    dismiss_popover(app);
    pl_canvas_update_banner(app);
    pl_client_call(app, "edit_topology", params, NULL, NULL);
  }
}

static void show_port_picker(PlApp *app, PlDevice *dev) {
  dismiss_popover(app);

  GtkWidget *pop = gtk_popover_new();
  gtk_widget_add_css_class(pop, "pl-popover");
  gtk_widget_set_parent(pop, app->canvas_area);
  double sx, sy;
  pl_world_to_screen(app->pan_x, app->pan_y, app->zoom, dev->x + 42.0, dev->y, &sx, &sy);
  GdkRectangle rect = {(int)sx, (int)sy, 1, 1};
  gtk_popover_set_pointing_to(GTK_POPOVER(pop), &rect);

  GtkWidget *vbox = gtk_box_new(GTK_ORIENTATION_VERTICAL, 4);
  char *hdr_txt = g_strdup_printf("%s Port (%s)",
                                  app->cable_from_port ? "Target" : "Source", dev->name);
  GtkWidget *hdr = gtk_label_new(hdr_txt);
  g_free(hdr_txt);
  gtk_widget_add_css_class(hdr, "pl-section-hdr");
  gtk_label_set_xalign(GTK_LABEL(hdr), 0.0f);
  gtk_box_append(GTK_BOX(vbox), hdr);

  GtkWidget *scroll = gtk_scrolled_window_new();
  gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(scroll), GTK_POLICY_NEVER, GTK_POLICY_AUTOMATIC);
  gtk_scrolled_window_set_max_content_height(GTK_SCROLLED_WINDOW(scroll), 220);
  gtk_scrolled_window_set_propagate_natural_height(GTK_SCROLLED_WINDOW(scroll), TRUE);

  GtkWidget *list = gtk_box_new(GTK_ORIENTATION_VERTICAL, 3);
  for (guint i = 0; i < dev->ports->len; i++) {
    PlPortInfo *p = g_ptr_array_index(dev->ports, i);
    bool busy = is_port_occupied(app->ws, dev->id, p->name);
    char *sp = pl_short_port(p->name);
    GtkWidget *btn = gtk_button_new();
    gtk_widget_add_css_class(btn, "pl-btn");
    gtk_widget_set_sensitive(btn, !busy);

    GtkWidget *row = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 12);
    GtkWidget *l1 = gtk_label_new(sp);
    gtk_widget_add_css_class(l1, "pl-mono");
    gtk_widget_set_hexpand(l1, TRUE);
    gtk_label_set_xalign(GTK_LABEL(l1), 0.0f);
    GtkWidget *l2 = gtk_label_new(busy ? "in use" : "free");
    gtk_widget_add_css_class(l2, busy ? "pl-muted" : "pl-up");
    gtk_box_append(GTK_BOX(row), l1);
    gtk_box_append(GTK_BOX(row), l2);
    gtk_button_set_child(GTK_BUTTON(btn), row);
    g_free(sp);

    PortPickData *pd = g_new0(PortPickData, 1);
    pd->app = app;
    pd->dev_id = g_strdup(dev->id);
    pd->port_name = g_strdup(p->name);
    g_signal_connect_data(btn, "clicked", G_CALLBACK(on_port_btn_clicked), pd, port_pick_free, 0);
    gtk_box_append(GTK_BOX(list), btn);
  }
  gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(scroll), list);
  gtk_box_append(GTK_BOX(vbox), scroll);
  gtk_popover_set_child(GTK_POPOVER(pop), vbox);

  app->active_popover = pop;
  gtk_popover_popup(GTK_POPOVER(pop));
}

typedef struct {
  PlApp *app;
  char *dev_id;
} CtxMenuData;

static void ctx_menu_free(gpointer d, GClosure *c) {
  CtxMenuData *cd = d;
  g_free(cd->dev_id);
  g_free(cd);
}

static void on_ctx_open_cli(GtkButton *btn, gpointer user_data) {
  CtxMenuData *cd = user_data;
  dismiss_popover(cd->app);
  pl_console_open_device(cd->app, cd->dev_id);
}

static void on_ctx_cable(GtkButton *btn, gpointer user_data) {
  CtxMenuData *cd = user_data;
  PlApp *app = cd->app;
  char *id = g_strdup(cd->dev_id);
  dismiss_popover(app);
  pl_app_set_tool(app, PL_TOOL_CABLE);
  PlDevice *d = pl_workspace_find_device(app->ws, id);
  if (d) show_port_picker(app, d);
  g_free(id);
}

static void on_ctx_reset(GtkButton *btn, gpointer user_data) {
  CtxMenuData *cd = user_data;
  PlApp *app = cd->app;
  JsonBuilder *b = json_builder_new();
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "ops");
  json_builder_begin_array(b);
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "op");
  json_builder_add_string_value(b, "reset_device");
  json_builder_set_member_name(b, "device");
  json_builder_add_string_value(b, cd->dev_id);
  json_builder_end_object(b);
  json_builder_end_array(b);
  json_builder_end_object(b);
  JsonNode *params = json_builder_get_root(b);
  g_object_unref(b);
  dismiss_popover(app);
  pl_client_call(app, "edit_topology", params, NULL, NULL);
}

static void on_ctx_delete(GtkButton *btn, gpointer user_data) {
  CtxMenuData *cd = user_data;
  PlApp *app = cd->app;
  JsonBuilder *b = json_builder_new();
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "ops");
  json_builder_begin_array(b);
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "op");
  json_builder_add_string_value(b, "remove_device");
  json_builder_set_member_name(b, "device");
  json_builder_add_string_value(b, cd->dev_id);
  json_builder_end_object(b);
  json_builder_end_array(b);
  json_builder_end_object(b);
  JsonNode *params = json_builder_get_root(b);
  g_object_unref(b);
  pl_console_close_device(app, cd->dev_id);
  dismiss_popover(app);
  pl_client_call(app, "edit_topology", params, NULL, NULL);
}

static void show_device_context_menu(PlApp *app, PlDevice *dev, double sx, double sy) {
  dismiss_popover(app);
  GtkWidget *pop = gtk_popover_new();
  gtk_widget_add_css_class(pop, "pl-popover");
  gtk_widget_set_parent(pop, app->canvas_area);
  GdkRectangle rect = {(int)sx, (int)sy, 1, 1};
  gtk_popover_set_pointing_to(GTK_POPOVER(pop), &rect);

  GtkWidget *vbox = gtk_box_new(GTK_ORIENTATION_VERTICAL, 4);

  struct {
    const char *label;
    GCallback cb;
  } items[] = {
      {"Open CLI Console", G_CALLBACK(on_ctx_open_cli)},
      {"Connect Cable...", G_CALLBACK(on_ctx_cable)},
      {"Reset Config", G_CALLBACK(on_ctx_reset)},
      {"Delete Device", G_CALLBACK(on_ctx_delete)},
  };

  for (size_t i = 0; i < G_N_ELEMENTS(items); i++) {
    GtkWidget *btn = gtk_button_new_with_label(items[i].label);
    gtk_widget_add_css_class(btn, "pl-btn");
    CtxMenuData *cd = g_new0(CtxMenuData, 1);
    cd->app = app;
    cd->dev_id = g_strdup(dev->id);
    g_signal_connect_data(btn, "clicked", items[i].cb, cd, ctx_menu_free, 0);
    gtk_box_append(GTK_BOX(vbox), btn);
  }
  gtk_popover_set_child(GTK_POPOVER(pop), vbox);
  app->active_popover = pop;
  gtk_popover_popup(GTK_POPOVER(pop));
}

/* ---- Topology Mutation Helpers ---- */

static void send_add_device(PlApp *app, PlDeviceKind kind, double wx, double wy) {
  const char *prefix = kind == PL_DEV_ROUTER ? "R" : kind == PL_DEV_SWITCH ? "SW" : "PC";
  const char *id_pref = kind == PL_DEV_ROUTER ? "r" : kind == PL_DEV_SWITCH ? "sw" : "pc";
  int num = 1;
  while (true) {
    char *cand = g_strdup_printf("%s%d", prefix, num);
    bool exists = app->ws && pl_workspace_find_device(app->ws, cand) != NULL;
    g_free(cand);
    if (!exists) break;
    num++;
  }
  char *name = g_strdup_printf("%s%d", prefix, num);
  char *id = g_strdup_printf("%s%d", id_pref, num);

  JsonBuilder *b = json_builder_new();
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "ops");
  json_builder_begin_array(b);
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "op");
  json_builder_add_string_value(b, "add_device");
  json_builder_set_member_name(b, "id");
  json_builder_add_string_value(b, id);
  json_builder_set_member_name(b, "kind");
  json_builder_add_string_value(b, pl_device_kind_str(kind));
  json_builder_set_member_name(b, "name");
  json_builder_add_string_value(b, name);
  json_builder_set_member_name(b, "x");
  json_builder_add_int_value(b, (gint64)llround(wx));
  json_builder_set_member_name(b, "y");
  json_builder_add_int_value(b, (gint64)llround(wy));
  json_builder_end_object(b);
  json_builder_end_array(b);
  json_builder_end_object(b);
  JsonNode *params = json_builder_get_root(b);
  g_object_unref(b);
  g_free(name);
  g_free(id);

  pl_client_call(app, "edit_topology", params, NULL, NULL);
}

/* ---- Gesture & Input Handlers ---- */

static void on_click_pressed(GtkGestureClick *gesture, int n_press, double sx, double sy,
                             gpointer user_data) {
  PlApp *app = user_data;
  dismiss_popover(app);

  guint btn = gtk_gesture_single_get_current_button(GTK_GESTURE_SINGLE(gesture));
  double wx, wy;
  pl_screen_to_world(app->pan_x, app->pan_y, app->zoom, sx, sy, &wx, &wy);

  if (app->pending_add_kind >= 0 && btn == GDK_BUTTON_PRIMARY) {
    PlDeviceKind k = (PlDeviceKind)app->pending_add_kind;
    app->pending_add_kind = -1;
    pl_app_refresh_header(app);
    pl_canvas_update_banner(app);
    send_add_device(app, k, wx, wy);
    return;
  }

  PlDevice *hit_dev = pl_hit_test_device(app->ws, wx, wy, NULL, 0, 0);

  if (btn == GDK_BUTTON_SECONDARY) {
    if (hit_dev) {
      pl_app_select_device(app, hit_dev->id);
      show_device_context_menu(app, hit_dev, sx, sy);
    }
    return;
  }

  if (btn != GDK_BUTTON_PRIMARY) return;

  if (app->tool == PL_TOOL_DELETE) {
    if (hit_dev) {
      JsonBuilder *b = json_builder_new();
      json_builder_begin_object(b);
      json_builder_set_member_name(b, "ops");
      json_builder_begin_array(b);
      json_builder_begin_object(b);
      json_builder_set_member_name(b, "op");
      json_builder_add_string_value(b, "remove_device");
      json_builder_set_member_name(b, "device");
      json_builder_add_string_value(b, hit_dev->id);
      json_builder_end_object(b);
      json_builder_end_array(b);
      json_builder_end_object(b);
      JsonNode *params = json_builder_get_root(b);
      g_object_unref(b);
      pl_console_close_device(app, hit_dev->id);
      pl_client_call(app, "edit_topology", params, NULL, NULL);
      return;
    }
    PlLink *hit_link = pl_hit_test_link(app->ws, wx, wy, 10.0 / app->zoom);
    if (hit_link) {
      JsonBuilder *b = json_builder_new();
      json_builder_begin_object(b);
      json_builder_set_member_name(b, "ops");
      json_builder_begin_array(b);
      json_builder_begin_object(b);
      json_builder_set_member_name(b, "op");
      json_builder_add_string_value(b, "disconnect");
      json_builder_set_member_name(b, "linkId");
      json_builder_add_string_value(b, hit_link->id);
      json_builder_end_object(b);
      json_builder_end_array(b);
      json_builder_end_object(b);
      JsonNode *params = json_builder_get_root(b);
      g_object_unref(b);
      pl_client_call(app, "edit_topology", params, NULL, NULL);
    }
    return;
  }

  if (app->tool == PL_TOOL_CABLE) {
    if (hit_dev) {
      if (!app->cable_from_dev || g_strcmp0(app->cable_from_dev, hit_dev->id) != 0 ||
          !app->cable_from_port) {
        show_port_picker(app, hit_dev);
      }
    } else {
      g_clear_pointer(&app->cable_from_dev, g_free);
      g_clear_pointer(&app->cable_from_port, g_free);
      pl_canvas_update_banner(app);
      gtk_widget_queue_draw(app->canvas_area);
    }
    return;
  }

  /* Select tool */
  if (hit_dev) {
    pl_app_select_device(app, hit_dev->id);
    if (n_press == 2) {
      pl_console_open_device(app, hit_dev->id);
    }
  } else {
    pl_app_select_device(app, NULL);
  }
}

static void on_drag_begin(GtkGestureDrag *drag, double sx, double sy, gpointer user_data) {
  PlApp *app = user_data;
  if (app->pending_add_kind >= 0) return;

  double wx, wy;
  pl_screen_to_world(app->pan_x, app->pan_y, app->zoom, sx, sy, &wx, &wy);
  PlDevice *hit = (app->tool == PL_TOOL_SELECT)
                      ? pl_hit_test_device(app->ws, wx, wy, NULL, 0, 0)
                      : NULL;

  if (hit) {
    g_free(app->dragging_device_id);
    app->dragging_device_id = g_strdup(hit->id);
    app->drag_offset_x = wx - hit->x;
    app->drag_offset_y = wy - hit->y;
    app->drag_cur_x = hit->x;
    app->drag_cur_y = hit->y;
    app->is_panning = false;
  } else if (app->tool == PL_TOOL_SELECT) {
    app->is_panning = true;
    app->pan_start_x = sx;
    app->pan_start_y = sy;
    app->pan_orig_x = app->pan_x;
    app->pan_orig_y = app->pan_y;
  }
}

static void on_drag_update(GtkGestureDrag *drag, double ox, double oy, gpointer user_data) {
  PlApp *app = user_data;
  if (app->dragging_device_id) {
    double sx = 0, sy = 0;
    gtk_gesture_drag_get_start_point(drag, &sx, &sy);
    double wx, wy;
    pl_screen_to_world(app->pan_x, app->pan_y, app->zoom, sx + ox, sy + oy, &wx, &wy);
    app->drag_cur_x = round(wx - app->drag_offset_x);
    app->drag_cur_y = round(wy - app->drag_offset_y);
    gtk_widget_queue_draw(app->canvas_area);
  } else if (app->is_panning) {
    app->pan_x = app->pan_orig_x + ox;
    app->pan_y = app->pan_orig_y + oy;
    gtk_widget_queue_draw(app->canvas_area);
  }
}

static void on_drag_end(GtkGestureDrag *drag, double ox, double oy, gpointer user_data) {
  PlApp *app = user_data;
  if (app->dragging_device_id) {
    PlDevice *d = pl_workspace_find_device(app->ws, app->dragging_device_id);
    if (d && (fabs(d->x - app->drag_cur_x) >= 2.0 || fabs(d->y - app->drag_cur_y) >= 2.0)) {
      JsonBuilder *b = json_builder_new();
      json_builder_begin_object(b);
      json_builder_set_member_name(b, "ops");
      json_builder_begin_array(b);
      json_builder_begin_object(b);
      json_builder_set_member_name(b, "op");
      json_builder_add_string_value(b, "move_device");
      json_builder_set_member_name(b, "device");
      json_builder_add_string_value(b, d->id);
      json_builder_set_member_name(b, "x");
      json_builder_add_int_value(b, (gint64)llround(app->drag_cur_x));
      json_builder_set_member_name(b, "y");
      json_builder_add_int_value(b, (gint64)llround(app->drag_cur_y));
      json_builder_end_object(b);
      json_builder_end_array(b);
      json_builder_end_object(b);
      JsonNode *params = json_builder_get_root(b);
      g_object_unref(b);

      d->x = app->drag_cur_x;
      d->y = app->drag_cur_y;
      pl_client_call(app, "edit_topology", params, NULL, NULL);
    }
    g_clear_pointer(&app->dragging_device_id, g_free);
    gtk_widget_queue_draw(app->canvas_area);
  }
  app->is_panning = false;
}

static void on_motion(GtkEventControllerMotion *ctrl, double sx, double sy, gpointer user_data) {
  PlApp *app = user_data;
  double wx, wy;
  pl_screen_to_world(app->pan_x, app->pan_y, app->zoom, sx, sy, &wx, &wy);
  PlDevice *hit = pl_hit_test_device(app->ws, wx, wy, NULL, 0, 0);
  const char *next_id = hit ? hit->id : NULL;
  if (g_strcmp0(app->hover_device_id, next_id) != 0) {
    g_free(app->hover_device_id);
    app->hover_device_id = next_id ? g_strdup(next_id) : NULL;
    gtk_widget_queue_draw(app->canvas_area);
  }
}

static gboolean on_scroll(GtkEventControllerScroll *ctrl, double dx, double dy,
                          gpointer user_data) {
  PlApp *app = user_data;
  double factor = dy < 0 ? 1.12 : 0.89;
  double next_z = app->zoom * factor;
  if (next_z < 0.35) next_z = 0.35;
  if (next_z > 2.5) next_z = 2.5;
  pl_canvas_set_zoom(app, next_z);
  return TRUE;
}

void pl_canvas_set_zoom(PlApp *app, double next_zoom) {
  if (!app) return;
  if (next_zoom < 0.35) next_zoom = 0.35;
  if (next_zoom > 2.5) next_zoom = 2.5;
  int w = gtk_widget_get_width(app->canvas_area);
  int h = gtk_widget_get_height(app->canvas_area);
  if (w > 10 && h > 10) {
    double cx = w * 0.5, cy = h * 0.5;
    double wx = (cx - app->pan_x) / app->zoom;
    double wy = (cy - app->pan_y) / app->zoom;
    app->zoom = next_zoom;
    app->pan_x = cx - wx * app->zoom;
    app->pan_y = cy - wy * app->zoom;
  } else {
    app->zoom = next_zoom;
  }
  if (app->zoom_label) {
    char *txt = g_strdup_printf("%d%%", (int)llround(app->zoom * 100.0));
    gtk_label_set_text(GTK_LABEL(app->zoom_label), txt);
    g_free(txt);
  }
  gtk_widget_queue_draw(app->canvas_area);
}

void pl_canvas_fit_topology(PlApp *app) {
  if (!app || !app->canvas_area) return;
  int w = gtk_widget_get_width(app->canvas_area);
  int h = gtk_widget_get_height(app->canvas_area);
  if (w <= 20) w = 840;
  if (h <= 20) h = 520;
  pl_compute_fit_transform(app->ws, (double)w, (double)h, &app->pan_x, &app->pan_y, &app->zoom);
  if (app->zoom_label) {
    char *txt = g_strdup_printf("%d%%", (int)llround(app->zoom * 100.0));
    gtk_label_set_text(GTK_LABEL(app->zoom_label), txt);
    g_free(txt);
  }
  gtk_widget_queue_draw(app->canvas_area);
}

void pl_canvas_update_banner(PlApp *app) {
  if (!app || !app->canvas_banner) return;
  if (app->pending_add_kind >= 0) {
    char *msg = g_strdup_printf("Click anywhere on canvas to place %s  (Esc to cancel)",
                                pl_device_kind_str((PlDeviceKind)app->pending_add_kind));
    gtk_label_set_text(GTK_LABEL(app->canvas_banner), msg);
    g_free(msg);
    gtk_widget_set_visible(app->canvas_banner, TRUE);
    return;
  }
  if (app->tool == PL_TOOL_CABLE) {
    if (app->cable_from_dev && app->cable_from_port) {
      PlDevice *d = pl_workspace_find_device(app->ws, app->cable_from_dev);
      char *sp = pl_short_port(app->cable_from_port);
      char *msg = g_strdup_printf("Cable from %s:%s -> Click target device",
                                  d ? d->name : app->cable_from_dev, sp);
      gtk_label_set_text(GTK_LABEL(app->canvas_banner), msg);
      g_free(sp);
      g_free(msg);
    } else {
      gtk_label_set_text(GTK_LABEL(app->canvas_banner),
                         "Cable mode: click source device to pick a port  (Esc to exit)");
    }
    gtk_widget_set_visible(app->canvas_banner, TRUE);
    return;
  }
  if (app->tool == PL_TOOL_DELETE) {
    gtk_label_set_text(GTK_LABEL(app->canvas_banner),
                       "Delete mode: click a device or cable to remove it  (Esc to exit)");
    gtk_widget_set_visible(app->canvas_banner, TRUE);
    return;
  }
  gtk_widget_set_visible(app->canvas_banner, FALSE);
}

static void on_zoom_out(GtkButton *b, gpointer user_data) {
  PlApp *app = user_data;
  pl_canvas_set_zoom(app, app->zoom - 0.15);
}

static void on_zoom_in(GtkButton *b, gpointer user_data) {
  PlApp *app = user_data;
  pl_canvas_set_zoom(app, app->zoom + 0.15);
}

static void on_zoom_fit(GtkButton *b, gpointer user_data) {
  pl_canvas_fit_topology(user_data);
}

static void on_canvas_resize(GtkDrawingArea *area, int width, int height, gpointer user_data) {
  PlApp *app = user_data;
  if (app->ws && app->ws->devices->len > 0 && !app->dragging_device_id && !app->is_panning) {
    pl_canvas_fit_topology(app);
  }
}

GtkWidget *pl_canvas_create(PlApp *app) {
  app->zoom = 1.0;
  app->pan_x = 40.0;
  app->pan_y = 30.0;

  GtkWidget *overlay = gtk_overlay_new();
  gtk_widget_set_hexpand(overlay, TRUE);
  gtk_widget_set_vexpand(overlay, TRUE);

  GtkWidget *area = gtk_drawing_area_new();
  gtk_widget_set_hexpand(area, TRUE);
  gtk_widget_set_vexpand(area, TRUE);
  gtk_drawing_area_set_draw_func(GTK_DRAWING_AREA(area), on_canvas_draw, app, NULL);
  g_signal_connect(area, "resize", G_CALLBACK(on_canvas_resize), app);
  app->canvas_area = area;
  gtk_overlay_set_child(GTK_OVERLAY(overlay), area);

  GtkGesture *click = gtk_gesture_click_new();
  gtk_gesture_single_set_button(GTK_GESTURE_SINGLE(click), 0);
  g_signal_connect(click, "pressed", G_CALLBACK(on_click_pressed), app);
  gtk_widget_add_controller(area, GTK_EVENT_CONTROLLER(click));

  GtkGesture *drag = gtk_gesture_drag_new();
  g_signal_connect(drag, "drag-begin", G_CALLBACK(on_drag_begin), app);
  g_signal_connect(drag, "drag-update", G_CALLBACK(on_drag_update), app);
  g_signal_connect(drag, "drag-end", G_CALLBACK(on_drag_end), app);
  gtk_widget_add_controller(area, GTK_EVENT_CONTROLLER(drag));

  GtkEventController *motion = gtk_event_controller_motion_new();
  g_signal_connect(motion, "motion", G_CALLBACK(on_motion), app);
  gtk_widget_add_controller(area, motion);

  GtkEventController *scroll = gtk_event_controller_scroll_new(GTK_EVENT_CONTROLLER_SCROLL_VERTICAL);
  g_signal_connect(scroll, "scroll", G_CALLBACK(on_scroll), app);
  gtk_widget_add_controller(area, scroll);

  /* Contextual Banner (top-center) */
  GtkWidget *banner = gtk_label_new("");
  gtk_widget_add_css_class(banner, "pl-banner");
  gtk_widget_set_halign(banner, GTK_ALIGN_CENTER);
  gtk_widget_set_valign(banner, GTK_ALIGN_START);
  gtk_widget_set_margin_top(banner, 12);
  gtk_widget_set_visible(banner, FALSE);
  app->canvas_banner = banner;
  gtk_overlay_add_overlay(GTK_OVERLAY(overlay), banner);

  /* Zoom HUD (bottom-right) */
  GtkWidget *hud = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 4);
  gtk_widget_add_css_class(hud, "pl-hud");
  gtk_widget_set_halign(hud, GTK_ALIGN_END);
  gtk_widget_set_valign(hud, GTK_ALIGN_END);
  gtk_widget_set_margin_end(hud, 12);
  gtk_widget_set_margin_bottom(hud, 12);

  app->btn_zoom_out = gtk_button_new_with_label("−");
  gtk_widget_add_css_class(app->btn_zoom_out, "pl-btn");
  app->zoom_label = gtk_label_new("100%");
  gtk_widget_add_css_class(app->zoom_label, "pl-mono");
  gtk_widget_set_margin_start(app->zoom_label, 4);
  gtk_widget_set_margin_end(app->zoom_label, 4);
  app->btn_zoom_in = gtk_button_new_with_label("+");
  gtk_widget_add_css_class(app->btn_zoom_in, "pl-btn");
  app->btn_zoom_fit = gtk_button_new_with_label("Fit");
  gtk_widget_add_css_class(app->btn_zoom_fit, "pl-btn");

  g_signal_connect(app->btn_zoom_out, "clicked", G_CALLBACK(on_zoom_out), app);
  g_signal_connect(app->btn_zoom_in, "clicked", G_CALLBACK(on_zoom_in), app);
  g_signal_connect(app->btn_zoom_fit, "clicked", G_CALLBACK(on_zoom_fit), app);

  gtk_box_append(GTK_BOX(hud), app->btn_zoom_out);
  gtk_box_append(GTK_BOX(hud), app->zoom_label);
  gtk_box_append(GTK_BOX(hud), app->btn_zoom_in);
  gtk_box_append(GTK_BOX(hud), app->btn_zoom_fit);
  gtk_overlay_add_overlay(GTK_OVERLAY(overlay), hud);

  /* Agent Toast Overlay (top-right) */
  GtkWidget *toast_box = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
  gtk_widget_add_css_class(toast_box, "pl-toast");
  gtk_widget_set_halign(toast_box, GTK_ALIGN_END);
  gtk_widget_set_valign(toast_box, GTK_ALIGN_START);
  gtk_widget_set_margin_top(toast_box, 12);
  gtk_widget_set_margin_end(toast_box, 12);
  gtk_widget_set_visible(toast_box, FALSE);
  GtkWidget *toast_lbl = gtk_label_new("");
  gtk_box_append(GTK_BOX(toast_box), toast_lbl);
  app->toast_box = toast_box;
  app->toast_label = toast_lbl;
  gtk_overlay_add_overlay(GTK_OVERLAY(overlay), toast_box);

  return overlay;
}
