#include "pl.h"
#include <math.h>
#include <string.h>

const char *pl_device_kind_str(PlDeviceKind kind) {
  switch (kind) {
    case PL_DEV_ROUTER:
      return "router";
    case PL_DEV_SWITCH:
      return "switch";
    case PL_DEV_PC:
      return "pc";
  }
  return "pc";
}

PlDeviceKind pl_device_kind_parse(const char *s) {
  if (!s) return PL_DEV_PC;
  if (g_strcmp0(s, "router") == 0) return PL_DEV_ROUTER;
  if (g_strcmp0(s, "switch") == 0) return PL_DEV_SWITCH;
  return PL_DEV_PC;
}

char *pl_short_port(const char *name) {
  if (!name) return g_strdup("");
  if (g_str_has_prefix(name, "GigabitEthernet")) {
    return g_strdup_printf("Gi%s", name + strlen("GigabitEthernet"));
  }
  if (g_str_has_prefix(name, "FastEthernet")) {
    return g_strdup_printf("Fa%s", name + strlen("FastEthernet"));
  }
  return g_strdup(name);
}

static const char *json_str_or(JsonObject *obj, const char *member, const char *fallback) {
  if (!obj || !json_object_has_member(obj, member)) return fallback;
  JsonNode *n = json_object_get_member(obj, member);
  if (!n || JSON_NODE_HOLDS_NULL(n)) return fallback;
  const char *v = json_node_get_string(n);
  return v ? v : fallback;
}

static int json_int_or(JsonObject *obj, const char *member, int fallback) {
  if (!obj || !json_object_has_member(obj, member)) return fallback;
  JsonNode *n = json_object_get_member(obj, member);
  if (!n || JSON_NODE_HOLDS_NULL(n)) return fallback;
  return (int)json_node_get_int(n);
}

static double json_dbl_or(JsonObject *obj, const char *member, double fallback) {
  if (!obj || !json_object_has_member(obj, member)) return fallback;
  JsonNode *n = json_object_get_member(obj, member);
  if (!n || JSON_NODE_HOLDS_NULL(n)) return fallback;
  return json_node_get_double(n);
}

static bool json_bool_or(JsonObject *obj, const char *member, bool fallback) {
  if (!obj || !json_object_has_member(obj, member)) return fallback;
  JsonNode *n = json_object_get_member(obj, member);
  if (!n || JSON_NODE_HOLDS_NULL(n)) return fallback;
  return json_node_get_boolean(n);
}

static void port_info_free(gpointer data) {
  PlPortInfo *p = data;
  if (!p) return;
  g_free(p->name);
  g_free(p->mac);
  g_free(p->status_str);
  g_free(p->proto_str);
  g_free(p->ip);
  g_free(p->mask);
  g_free(p->sp_mode);
  g_free(p->sp_trunk_vlans);
  g_free(p);
}

static void subif_info_free(gpointer data) {
  PlSubifInfo *s = data;
  if (!s) return;
  g_free(s->name);
  g_free(s->ip);
  g_free(s->mask);
  g_free(s);
}

static void device_free(gpointer data) {
  PlDevice *d = data;
  if (!d) return;
  g_free(d->id);
  g_free(d->name);
  g_free(d->ip_badge);
  if (d->ports) g_ptr_array_unref(d->ports);
  g_free(d);
}

static void link_free(gpointer data) {
  PlLink *l = data;
  if (!l) return;
  g_free(l->id);
  g_free(l->a_dev);
  g_free(l->a_port);
  g_free(l->b_dev);
  g_free(l->b_port);
  g_free(l);
}

static void check_result_free(gpointer data) {
  PlCheckResult *c = data;
  if (!c) return;
  g_free(c->id);
  g_free(c->description);
  g_free(c->evidence);
  g_free(c);
}

void pl_grade_free(PlGradeResult *g) {
  if (!g) return;
  if (g->checks) g_ptr_array_unref(g->checks);
  g_free(g);
}

static void lab_task_free(PlLabTask *t) {
  if (!t) return;
  g_free(t->title);
  g_free(t->description);
  if (t->objectives) g_ptr_array_unref(t->objectives);
  if (t->hints) g_ptr_array_unref(t->hints);
  g_free(t);
}

static void saved_lab_free(gpointer data) {
  PlSavedLab *s = data;
  if (!s) return;
  g_free(s->name);
  g_free(s->path);
  g_free(s->title);
  g_free(s);
}

void pl_packet_anim_free(PlPacketAnim *a) {
  if (!a) return;
  g_free(a->key);
  g_free(a->protocol);
  g_free(a->from_dev);
  g_free(a->to_dev);
  g_free(a);
}

void pl_workspace_free(PlWorkspace *ws) {
  if (!ws) return;
  g_free(ws->session_id);
  g_free(ws->lab_name);
  g_free(ws->file_path);
  if (ws->devices) g_ptr_array_unref(ws->devices);
  if (ws->links) g_ptr_array_unref(ws->links);
  lab_task_free(ws->lab_task);
  pl_grade_free(ws->grade);
  if (ws->saved_labs) g_ptr_array_unref(ws->saved_labs);
  g_free(ws);
}

void pl_detail_free(PlDeviceDetail *d) {
  if (!d) return;
  g_free(d->id);
  g_free(d->name);
  g_free(d->default_gw);
  g_free(d->running_config);
  if (d->ports) g_ptr_array_unref(d->ports);
  if (d->subifs) g_ptr_array_unref(d->subifs);
  if (d->vlans) g_ptr_array_unref(d->vlans);
  if (d->mac_rows) g_ptr_array_unref(d->mac_rows);
  if (d->rib_rows) g_ptr_array_unref(d->rib_rows);
  if (d->ospf_rows) g_ptr_array_unref(d->ospf_rows);
  if (d->dhcp_rows) g_ptr_array_unref(d->dhcp_rows);
  if (d->arp_rows) g_ptr_array_unref(d->arp_rows);
  g_free(d);
}

PlGradeResult *pl_parse_grade_result(JsonObject *obj) {
  if (!obj) return NULL;
  PlGradeResult *g = g_new0(PlGradeResult, 1);
  g->passed = json_bool_or(obj, "passed", false);
  g->score = json_int_or(obj, "score", 0);
  g->max_score = json_int_or(obj, "maxScore", 0);
  g->percentage = json_int_or(obj, "percentage", 0);
  g->source_revision = json_int_or(obj, "sourceRevision", 0);
  g->isolated = json_bool_or(obj, "isolated", true);
  g->checks = g_ptr_array_new_with_free_func(check_result_free);

  if (json_object_has_member(obj, "checks")) {
    JsonArray *arr = json_object_get_array_member(obj, "checks");
    guint len = arr ? json_array_get_length(arr) : 0;
    for (guint i = 0; i < len; i++) {
      JsonObject *co = json_array_get_object_element(arr, i);
      if (!co) continue;
      PlCheckResult *c = g_new0(PlCheckResult, 1);
      c->id = g_strdup(json_str_or(co, "id", ""));
      c->description = g_strdup(json_str_or(co, "description", ""));
      c->passed = json_bool_or(co, "passed", false);
      c->points = json_int_or(co, "points", 0);
      c->earned = json_int_or(co, "earned", 0);
      c->evidence = g_strdup(json_str_or(co, "evidence", ""));
      g_ptr_array_add(g->checks, c);
    }
  }
  return g;
}

static PlLabTask *parse_lab_task(JsonObject *obj) {
  if (!obj) return NULL;
  PlLabTask *t = g_new0(PlLabTask, 1);
  t->title = g_strdup(json_str_or(obj, "title", "Lab Scenario"));
  t->description = g_strdup(json_str_or(obj, "description", ""));
  t->objectives = g_ptr_array_new_with_free_func(g_free);
  t->hints = g_ptr_array_new_with_free_func(g_free);

  if (json_object_has_member(obj, "objectives")) {
    JsonArray *arr = json_object_get_array_member(obj, "objectives");
    guint n = arr ? json_array_get_length(arr) : 0;
    for (guint i = 0; i < n; i++) {
      const char *s = json_array_get_string_element(arr, i);
      if (s) g_ptr_array_add(t->objectives, g_strdup(s));
    }
  }
  if (json_object_has_member(obj, "hints")) {
    JsonArray *arr = json_object_get_array_member(obj, "hints");
    guint n = arr ? json_array_get_length(arr) : 0;
    for (guint i = 0; i < n; i++) {
      const char *s = json_array_get_string_element(arr, i);
      if (s) g_ptr_array_add(t->hints, g_strdup(s));
    }
  }
  return t;
}

static char *format_trunk_vlans(JsonObject *sp) {
  if (!sp || !json_object_has_member(sp, "trunkAllowedVlans")) return g_strdup("all");
  JsonNode *n = json_object_get_member(sp, "trunkAllowedVlans");
  if (JSON_NODE_HOLDS_VALUE(n)) return g_strdup(json_node_get_string(n));
  if (JSON_NODE_HOLDS_ARRAY(n)) {
    JsonArray *arr = json_node_get_array(n);
    guint len = json_array_get_length(arr);
    GString *sb = g_string_new("");
    for (guint i = 0; i < len; i++) {
      if (i > 0) g_string_append_c(sb, ',');
      g_string_append_printf(sb, "%d", (int)json_array_get_int_element(arr, i));
    }
    return g_string_free(sb, FALSE);
  }
  return g_strdup("all");
}

PlWorkspace *pl_parse_snapshot_envelope(JsonObject *root) {
  if (!root) return NULL;
  JsonObject *snap = root;
  if (json_object_has_member(root, "snapshot")) {
    snap = json_object_get_object_member(root, "snapshot");
  }
  if (!snap || !json_object_has_member(snap, "topology")) return NULL;

  JsonObject *topo = json_object_get_object_member(snap, "topology");
  JsonObject *link_states = json_object_has_member(snap, "linkStates")
                                ? json_object_get_object_member(snap, "linkStates")
                                : NULL;

  PlWorkspace *ws = g_new0(PlWorkspace, 1);
  ws->session_id = g_strdup(json_str_or(snap, "sessionId", "default"));
  ws->lab_name = g_strdup(json_str_or(topo, "name", "Practice Lab"));
  const char *fp = json_str_or(snap, "filePath", NULL);
  ws->file_path = fp ? g_strdup(fp) : NULL;
  ws->revision = json_int_or(snap, "revision", 0);
  ws->dirty = json_bool_or(snap, "dirty", false);
  ws->devices = g_ptr_array_new_with_free_func(device_free);
  ws->links = g_ptr_array_new_with_free_func(link_free);
  ws->saved_labs = g_ptr_array_new_with_free_func(saved_lab_free);

  if (json_object_has_member(topo, "labTask")) {
    JsonNode *lt = json_object_get_member(topo, "labTask");
    if (lt && JSON_NODE_HOLDS_OBJECT(lt)) {
      ws->lab_task = parse_lab_task(json_node_get_object(lt));
    }
  }
  if (json_object_has_member(snap, "lastGrade")) {
    JsonNode *lg = json_object_get_member(snap, "lastGrade");
    if (lg && JSON_NODE_HOLDS_OBJECT(lg)) {
      ws->grade = pl_parse_grade_result(json_node_get_object(lg));
    }
  }

  /* Parse devices */
  JsonObject *devs = json_object_get_object_member(topo, "devices");
  if (devs) {
    GList *keys = json_object_get_members(devs);
    for (GList *it = keys; it; it = it->next) {
      const char *key = it->data;
      JsonObject *do_obj = json_object_get_object_member(devs, key);
      if (!do_obj) continue;

      PlDevice *d = g_new0(PlDevice, 1);
      d->id = g_strdup(json_str_or(do_obj, "id", key));
      d->name = g_strdup(json_str_or(do_obj, "name", d->id));
      d->kind = pl_device_kind_parse(json_str_or(do_obj, "kind", "pc"));
      d->x = json_dbl_or(do_obj, "x", 160.0);
      d->y = json_dbl_or(do_obj, "y", 160.0);
      d->ports = g_ptr_array_new_with_free_func(port_info_free);

      JsonObject *ifaces = json_object_has_member(do_obj, "interfaces")
                               ? json_object_get_object_member(do_obj, "interfaces")
                               : NULL;
      if (ifaces) {
        GList *pkeys = json_object_get_members(ifaces);
        for (GList *pit = pkeys; pit; pit = pit->next) {
          const char *pname = pit->data;
          JsonObject *io = json_object_get_object_member(ifaces, pname);
          if (!io) continue;
          PlPortInfo *p = g_new0(PlPortInfo, 1);
          p->name = g_strdup(json_str_or(io, "name", pname));
          p->mac = g_strdup(json_str_or(io, "mac", ""));
          p->admin_up = json_bool_or(io, "adminUp", true);

          char *ls_key = g_strdup_printf("%s:%s", d->id, p->name);
          JsonObject *ls = (link_states && json_object_has_member(link_states, ls_key))
                               ? json_object_get_object_member(link_states, ls_key)
                               : NULL;
          g_free(ls_key);
          p->status_str = g_strdup(json_str_or(ls, "status", "down"));
          p->proto_str = g_strdup(json_str_or(ls, "lineProtocol", "down"));
          p->status_up = g_strcmp0(p->status_str, "up") == 0;
          p->proto_up = g_strcmp0(p->proto_str, "up") == 0;

          if (json_object_has_member(io, "ipv4")) {
            JsonNode *ipn = json_object_get_member(io, "ipv4");
            if (ipn && JSON_NODE_HOLDS_OBJECT(ipn)) {
              JsonObject *ipo = json_node_get_object(ipn);
              p->ip = g_strdup(json_str_or(ipo, "address", ""));
              p->mask = g_strdup(json_str_or(ipo, "mask", ""));
              if (!d->ip_badge && p->ip && *p->ip) {
                d->ip_badge = g_strdup(p->ip);
              }
            }
          }
          if (!d->ip_badge && json_object_has_member(io, "subinterfaces")) {
            JsonObject *subs = json_object_get_object_member(io, "subinterfaces");
            GList *sk = subs ? json_object_get_members(subs) : NULL;
            for (GList *sit = sk; sit; sit = sit->next) {
              JsonObject *so = json_object_get_object_member(subs, sit->data);
              if (so && json_object_has_member(so, "ipv4")) {
                JsonNode *sip = json_object_get_member(so, "ipv4");
                if (sip && JSON_NODE_HOLDS_OBJECT(sip)) {
                  const char *addr = json_str_or(json_node_get_object(sip), "address", NULL);
                  if (addr) {
                    d->ip_badge = g_strdup_printf("%s*", addr);
                    break;
                  }
                }
              }
            }
            g_list_free(sk);
          }
          g_ptr_array_add(d->ports, p);
        }
        g_list_free(pkeys);
      }

      g_ptr_array_add(ws->devices, d);
    }
    g_list_free(keys);
  }

  /* Parse links */
  if (json_object_has_member(topo, "links")) {
    JsonArray *larr = json_object_get_array_member(topo, "links");
    guint n = larr ? json_array_get_length(larr) : 0;
    for (guint i = 0; i < n; i++) {
      JsonObject *lo = json_array_get_object_element(larr, i);
      if (!lo) continue;
      PlLink *l = g_new0(PlLink, 1);
      l->id = g_strdup(json_str_or(lo, "id", ""));
      l->a_dev = g_strdup(json_str_or(lo, "aDeviceId", ""));
      l->a_port = g_strdup(json_str_or(lo, "aPort", ""));
      l->b_dev = g_strdup(json_str_or(lo, "bDeviceId", ""));
      l->b_port = g_strdup(json_str_or(lo, "bPort", ""));

      char *ka = g_strdup_printf("%s:%s", l->a_dev, l->a_port);
      char *kb = g_strdup_printf("%s:%s", l->b_dev, l->b_port);
      JsonObject *sa = (link_states && json_object_has_member(link_states, ka))
                           ? json_object_get_object_member(link_states, ka)
                           : NULL;
      JsonObject *sb = (link_states && json_object_has_member(link_states, kb))
                           ? json_object_get_object_member(link_states, kb)
                           : NULL;
      g_free(ka);
      g_free(kb);
      l->a_up = g_strcmp0(json_str_or(sa, "status", "down"), "up") == 0;
      l->b_up = g_strcmp0(json_str_or(sb, "status", "down"), "up") == 0;
      g_ptr_array_add(ws->links, l);
    }
  }

  /* Optional savedLabs from labs envelope */
  if (json_object_has_member(root, "labs")) {
    JsonObject *labs_obj = json_object_get_object_member(root, "labs");
    if (labs_obj && json_object_has_member(labs_obj, "savedLabs")) {
      JsonArray *sarr = json_object_get_array_member(labs_obj, "savedLabs");
      guint n = sarr ? json_array_get_length(sarr) : 0;
      for (guint i = 0; i < n; i++) {
        JsonObject *so = json_array_get_object_element(sarr, i);
        if (!so) continue;
        PlSavedLab *sl = g_new0(PlSavedLab, 1);
        sl->name = g_strdup(json_str_or(so, "name", ""));
        sl->path = g_strdup(json_str_or(so, "path", ""));
        sl->title = g_strdup(json_str_or(so, "title", sl->name));
        g_ptr_array_add(ws->saved_labs, sl);
      }
    }
  }

  return ws;
}

PlDeviceDetail *pl_parse_device_detail(JsonObject *obj) {
  if (!obj) return NULL;
  PlDeviceDetail *d = g_new0(PlDeviceDetail, 1);
  d->id = g_strdup(json_str_or(obj, "id", ""));
  d->name = g_strdup(json_str_or(obj, "name", ""));
  d->kind = pl_device_kind_parse(json_str_or(obj, "kind", "pc"));
  d->revision = json_int_or(obj, "revision", 0);
  const char *gw = json_str_or(obj, "defaultGateway", NULL);
  d->default_gw = gw ? g_strdup(gw) : NULL;
  d->running_config = g_strdup(json_str_or(obj, "runningConfig", ""));

  d->ports = g_ptr_array_new_with_free_func(port_info_free);
  d->subifs = g_ptr_array_new_with_free_func(subif_info_free);
  d->vlans = g_ptr_array_new_with_free_func(g_free);
  d->mac_rows = g_ptr_array_new_with_free_func(g_free);
  d->rib_rows = g_ptr_array_new_with_free_func(g_free);
  d->ospf_rows = g_ptr_array_new_with_free_func(g_free);
  d->dhcp_rows = g_ptr_array_new_with_free_func(g_free);
  d->arp_rows = g_ptr_array_new_with_free_func(g_free);

  if (json_object_has_member(obj, "interfaces")) {
    JsonArray *arr = json_object_get_array_member(obj, "interfaces");
    guint n = arr ? json_array_get_length(arr) : 0;
    for (guint i = 0; i < n; i++) {
      JsonObject *io = json_array_get_object_element(arr, i);
      if (!io) continue;
      PlPortInfo *p = g_new0(PlPortInfo, 1);
      p->name = g_strdup(json_str_or(io, "name", ""));
      p->mac = g_strdup(json_str_or(io, "mac", ""));
      p->admin_up = json_bool_or(io, "adminUp", true);
      p->status_str = g_strdup(json_str_or(io, "status", "down"));
      p->proto_str = g_strdup(json_str_or(io, "lineProtocol", "down"));
      p->status_up = g_strcmp0(p->status_str, "up") == 0;
      p->proto_up = g_strcmp0(p->proto_str, "up") == 0;

      if (json_object_has_member(io, "ipv4")) {
        JsonNode *ipn = json_object_get_member(io, "ipv4");
        if (ipn && JSON_NODE_HOLDS_OBJECT(ipn)) {
          JsonObject *ipo = json_node_get_object(ipn);
          p->ip = g_strdup(json_str_or(ipo, "address", ""));
          p->mask = g_strdup(json_str_or(ipo, "mask", ""));
        }
      }
      if (json_object_has_member(io, "switchport")) {
        JsonNode *spn = json_object_get_member(io, "switchport");
        if (spn && JSON_NODE_HOLDS_OBJECT(spn)) {
          JsonObject *spo = json_node_get_object(spn);
          p->sp_mode = g_strdup(json_str_or(spo, "mode", "access"));
          p->sp_access_vlan = json_int_or(spo, "accessVlan", 1);
          p->sp_trunk_vlans = format_trunk_vlans(spo);
        }
      }
      if (json_object_has_member(io, "subinterfaces")) {
        JsonArray *sarr = json_object_get_array_member(io, "subinterfaces");
        guint sn = sarr ? json_array_get_length(sarr) : 0;
        p->has_subifs = sn > 0;
        p->subif_count = (int)sn;
        for (guint j = 0; j < sn; j++) {
          JsonObject *so = json_array_get_object_element(sarr, j);
          if (!so) continue;
          PlSubifInfo *sub = g_new0(PlSubifInfo, 1);
          sub->name = g_strdup(json_str_or(so, "name", ""));
          sub->status_up = g_strcmp0(json_str_or(so, "status", "down"), "up") == 0;
          sub->proto_up = g_strcmp0(json_str_or(so, "lineProtocol", "down"), "up") == 0;
          sub->dot1q_vlan = json_int_or(so, "dot1qVlan", 0);
          if (json_object_has_member(so, "ipv4")) {
            JsonNode *sip = json_object_get_member(so, "ipv4");
            if (sip && JSON_NODE_HOLDS_OBJECT(sip)) {
              JsonObject *sipo = json_node_get_object(sip);
              sub->ip = g_strdup(json_str_or(sipo, "address", ""));
              sub->mask = g_strdup(json_str_or(sipo, "mask", ""));
            }
          }
          g_ptr_array_add(d->subifs, sub);
        }
      }
      g_ptr_array_add(d->ports, p);
    }
  }

  if (json_object_has_member(obj, "vlans")) {
    JsonArray *arr = json_object_get_array_member(obj, "vlans");
    guint n = arr ? json_array_get_length(arr) : 0;
    for (guint i = 0; i < n; i++) {
      JsonObject *vo = json_array_get_object_element(arr, i);
      if (vo) {
        g_ptr_array_add(d->vlans, g_strdup_printf("VLAN %-4d  %s",
                                                  json_int_or(vo, "id", 1),
                                                  json_str_or(vo, "name", "")));
      }
    }
  }

  if (json_object_has_member(obj, "macTable")) {
    JsonArray *arr = json_object_get_array_member(obj, "macTable");
    guint n = arr ? json_array_get_length(arr) : 0;
    for (guint i = 0; i < n; i++) {
      JsonObject *mo = json_array_get_object_element(arr, i);
      if (mo) {
        char *sp = pl_short_port(json_str_or(mo, "port", ""));
        g_ptr_array_add(d->mac_rows, g_strdup_printf("V%-3d  %s  ->  %s",
                                                     json_int_or(mo, "vlan", 1),
                                                     json_str_or(mo, "mac", ""),
                                                     sp));
        g_free(sp);
      }
    }
  }

  if (json_object_has_member(obj, "routingTable")) {
    JsonArray *arr = json_object_get_array_member(obj, "routingTable");
    guint n = arr ? json_array_get_length(arr) : 0;
    for (guint i = 0; i < n; i++) {
      JsonObject *ro = json_array_get_object_element(arr, i);
      if (!ro) continue;
      const char *nh = json_str_or(ro, "nextHop", NULL);
      const char *ex = json_str_or(ro, "exitInterface", "");
      if (nh && *nh) {
        g_ptr_array_add(d->rib_rows, g_strdup_printf("%-2s %s/%d via %s (%s)",
                                                     json_str_or(ro, "code", ""),
                                                     json_str_or(ro, "destination", ""),
                                                     json_int_or(ro, "cidr", 0),
                                                     nh, ex));
      } else {
        g_ptr_array_add(d->rib_rows, g_strdup_printf("%-2s %s/%d connected %s",
                                                     json_str_or(ro, "code", ""),
                                                     json_str_or(ro, "destination", ""),
                                                     json_int_or(ro, "cidr", 0),
                                                     ex));
      }
    }
  }

  if (json_object_has_member(obj, "ospfNeighbors")) {
    JsonArray *arr = json_object_get_array_member(obj, "ospfNeighbors");
    guint n = arr ? json_array_get_length(arr) : 0;
    for (guint i = 0; i < n; i++) {
      JsonObject *no = json_array_get_object_element(arr, i);
      if (no) {
        g_ptr_array_add(d->ospf_rows, g_strdup_printf("%s [%s/%s] @ %s (%s)",
                                                      json_str_or(no, "routerId", ""),
                                                      json_str_or(no, "state", ""),
                                                      json_str_or(no, "role", ""),
                                                      json_str_or(no, "peerIp", ""),
                                                      json_str_or(no, "interfaceName", "")));
      }
    }
  }

  if (json_object_has_member(obj, "dhcpLeases")) {
    JsonArray *arr = json_object_get_array_member(obj, "dhcpLeases");
    guint n = arr ? json_array_get_length(arr) : 0;
    for (guint i = 0; i < n; i++) {
      JsonObject *lo = json_array_get_object_element(arr, i);
      if (lo) {
        g_ptr_array_add(d->dhcp_rows, g_strdup_printf("%s -> %s (%s)",
                                                      json_str_or(lo, "ip", ""),
                                                      json_str_or(lo, "mac", ""),
                                                      json_str_or(lo, "poolName", "")));
      }
    }
  }

  if (json_object_has_member(obj, "arpTable")) {
    JsonArray *arr = json_object_get_array_member(obj, "arpTable");
    guint n = arr ? json_array_get_length(arr) : 0;
    for (guint i = 0; i < n; i++) {
      JsonObject *ao = json_array_get_object_element(arr, i);
      if (ao) {
        g_ptr_array_add(d->arp_rows, g_strdup_printf("%-15s -> %s (%s)",
                                                     json_str_or(ao, "ip", ""),
                                                     json_str_or(ao, "mac", ""),
                                                     json_str_or(ao, "interfaceName", "")));
      }
    }
  }

  return d;
}

void pl_parse_packet_trace_into(JsonObject *payload, GPtrArray *anims_out) {
  if (!payload || !anims_out || !json_object_has_member(payload, "trace")) return;
  JsonArray *arr = json_object_get_array_member(payload, "trace");
  guint n = arr ? json_array_get_length(arr) : 0;
  int64_t now = g_get_monotonic_time();
  const int64_t step_us = 340000;
  int shown = 0;

  for (guint i = 0; i < n && shown < 24; i++) {
    JsonObject *ev = json_array_get_object_element(arr, i);
    if (!ev || json_bool_or(ev, "dropped", false)) continue;
    PlPacketAnim *a = g_new0(PlPacketAnim, 1);
    a->key = g_strdup_printf("%" G_GINT64_FORMAT "-%u", now, i);
    a->protocol = g_strdup(json_str_or(ev, "protocol", "ETH"));
    a->from_dev = g_strdup(json_str_or(ev, "fromDeviceId", ""));
    a->to_dev = g_strdup(json_str_or(ev, "toDeviceId", ""));
    a->vlan_id = json_int_or(ev, "vlanId", 0);
    a->start_us = now + (int64_t)shown * step_us;
    a->duration_us = step_us;
    g_ptr_array_add(anims_out, a);
    shown++;
  }
}

PlDevice *pl_workspace_find_device(PlWorkspace *ws, const char *id_or_name) {
  if (!ws || !id_or_name) return NULL;
  for (guint i = 0; i < ws->devices->len; i++) {
    PlDevice *d = g_ptr_array_index(ws->devices, i);
    if (g_strcmp0(d->id, id_or_name) == 0 || g_ascii_strcasecmp(d->name, id_or_name) == 0) {
      return d;
    }
  }
  return NULL;
}

void pl_world_to_screen(double pan_x, double pan_y, double zoom, double wx, double wy,
                        double *sx, double *sy) {
  if (sx) *sx = wx * zoom + pan_x;
  if (sy) *sy = wy * zoom + pan_y;
}

void pl_screen_to_world(double pan_x, double pan_y, double zoom, double sx, double sy,
                        double *wx, double *wy) {
  double z = zoom > 0.01 ? zoom : 1.0;
  if (wx) *wx = (sx - pan_x) / z;
  if (wy) *wy = (sy - pan_y) / z;
}

PlDevice *pl_hit_test_device(PlWorkspace *ws, double wx, double wy, const char *drag_id,
                              double drag_x, double drag_y) {
  if (!ws) return NULL;
  /* Reverse iterate so top-most rendered node wins */
  for (int i = (int)ws->devices->len - 1; i >= 0; i--) {
    PlDevice *d = g_ptr_array_index(ws->devices, (guint)i);
    double dx = (drag_id && g_strcmp0(d->id, drag_id) == 0) ? drag_x : d->x;
    double dy = (drag_id && g_strcmp0(d->id, drag_id) == 0) ? drag_y : d->y;
    if (fabs(wx - dx) <= 44.0 && fabs(wy - dy) <= 42.0) {
      return d;
    }
  }
  return NULL;
}

static double dist_point_to_segment(double px, double py, double x1, double y1,
                                    double x2, double y2) {
  double dx = x2 - x1;
  double dy = y2 - y1;
  double len2 = dx * dx + dy * dy;
  if (len2 <= 0.0001) return hypot(px - x1, py - y1);
  double t = ((px - x1) * dx + (py - y1) * dy) / len2;
  if (t < 0.0) t = 0.0;
  if (t > 1.0) t = 1.0;
  return hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

PlLink *pl_hit_test_link(PlWorkspace *ws, double wx, double wy, double max_dist) {
  if (!ws) return NULL;
  for (guint i = 0; i < ws->links->len; i++) {
    PlLink *l = g_ptr_array_index(ws->links, i);
    PlDevice *a = pl_workspace_find_device(ws, l->a_dev);
    PlDevice *b = pl_workspace_find_device(ws, l->b_dev);
    if (!a || !b) continue;
    if (dist_point_to_segment(wx, wy, a->x, a->y, b->x, b->y) <= max_dist) {
      return l;
    }
  }
  return NULL;
}

void pl_compute_fit_transform(PlWorkspace *ws, double width, double height,
                              double *pan_x, double *pan_y, double *zoom) {
  if (!ws || ws->devices->len == 0 || width <= 40 || height <= 40) {
    if (pan_x) *pan_x = 40.0;
    if (pan_y) *pan_y = 30.0;
    if (zoom) *zoom = 1.0;
    return;
  }
  double min_x = 1e9, min_y = 1e9, max_x = -1e9, max_y = -1e9;
  for (guint i = 0; i < ws->devices->len; i++) {
    PlDevice *d = g_ptr_array_index(ws->devices, i);
    if (d->x < min_x) min_x = d->x;
    if (d->y < min_y) min_y = d->y;
    if (d->x > max_x) max_x = d->x;
    if (d->y > max_y) max_y = d->y;
  }
  double pad = 110.0;
  double bw = fmax(220.0, (max_x - min_x) + pad * 2.0);
  double bh = fmax(180.0, (max_y - min_y) + pad * 2.0);
  double z = fmin(width / bw, height / bh);
  if (z < 0.45) z = 0.45;
  if (z > 1.35) z = 1.35;
  double cx = (min_x + max_x) * 0.5;
  double cy = (min_y + max_y) * 0.5;
  if (zoom) *zoom = z;
  if (pan_x) *pan_x = width * 0.5 - cx * z;
  if (pan_y) *pan_y = height * 0.5 - cy * z;
}
