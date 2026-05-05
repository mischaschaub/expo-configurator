<?php
/**
 * Plugin Name: Fabets USDZ Mail Endpoint
 * Description: REST endpoint fuer USDZ Upload + E-Mail Versand fuer den Expo Configurator.
 * Version: 1.7.3
 */

if (!defined('ABSPATH')) {
    exit;
}

define('FABETS_USDZ_MAX_FILESIZE', 25 * 1024 * 1024); // 25 MB
define('FABETS_USDZ_OPTION_API_KEY', 'fabets_usdz_api_key');
/** Name der PHP-Konstante fuer abwaertskompatible API-Keys (alte Einzeldatei/wp-config). */
define('FABETS_USDZ_API_KEY_LEGACY_CONSTANT', 'FABETS_USDZ_API_KEY');
/** Legacy fallback, falls die Option „Parts-Kategorie“ leer ist und diese Kategorie auf der Site existiert. */
define('FABETS_PARTS_CATEGORY_ID', 38);
define('FABETS_PARTS_CATEGORY_OPTION', 'fabets_parts_category_id');
define('FABETS_DEMO_PROJECTS_OPTION', 'fabets_demo_projects_v1');
define('FABETS_DEMO_PROJECTS_MAX_ITEMS', 24);
define('FABETS_STUDIO_PUBLIC_CONFIG_OPTION', 'fabets_studio_public_config_v1');
define('FABETS_PART_GLB_MAX_FILESIZE', 50 * 1024 * 1024); // 50 MB

/**
 * Kompatibilitaet alte Einzeldatei: Key stand als PHP-Konstante FABETS_USDZ_API_KEY (ohne wp_options).
 * Einmalig in fabets_usdz_api_key schreiben, damit dieselbe Option wie bei Ordner-Installationen gilt.
 */
add_action('plugins_loaded', static function (): void {
    $cur = get_option(FABETS_USDZ_OPTION_API_KEY, '');
    if (is_string($cur) && trim($cur) !== '') {
        return;
    }
    if (!defined(FABETS_USDZ_API_KEY_LEGACY_CONSTANT)) {
        return;
    }
    $k = trim((string) constant(FABETS_USDZ_API_KEY_LEGACY_CONSTANT));
    if ($k === '' || $k === 'CHANGE_ME_LONG_RANDOM_KEY') {
        return;
    }
    update_option(FABETS_USDZ_OPTION_API_KEY, $k);
}, 1);

/**
 * Szene-/HDRI-Einstellungen aus dem Configurator-Snapshot filtern (Whitelist).
 *
 * @param mixed $raw
 * @return array
 */
function fabets_sanitize_scene_settings($raw) {
    if (!is_array($raw)) {
        return [];
    }
    $presets = ['city', 'sunset', 'dawn', 'night', 'warehouse', 'forest', 'apartment', 'studio', 'park', 'lobby'];
    $out = [];
    if (isset($raw['hdri']) && is_string($raw['hdri']) && in_array($raw['hdri'], $presets, true)) {
        $out['hdri'] = $raw['hdri'];
    }
    foreach (['envIntensity', 'envBlur', 'floorOffset', 'dirLightIntensity', 'ambientLightIntensity', 'tripodLightIntensity', 'spotAngle', 'viewCubeYaw', 'cameraFov', 'globalScale'] as $f) {
        if (isset($raw[$f]) && is_numeric($raw[$f])) {
            $out[$f] = (float) $raw[$f];
        }
    }
    foreach (['showHdriBackground', 'showGrid', 'showFloor', 'isPerspective', 'isMirrorXActive', 'isMirrorZActive', 'showDyneemaCables', 'metaVolumeDemoEnabled', 'isStaticsActive'] as $b) {
        if (array_key_exists($b, $raw)) {
            $out[$b] = !empty($raw[$b]);
        }
    }
    if (isset($raw['cameraView']) && is_string($raw['cameraView'])) {
        $cv = sanitize_key($raw['cameraView']);
        if ($cv !== '' && strlen($cv) <= 32) {
            $out['cameraView'] = $cv;
        }
    }
    if (isset($raw['gridColor']) && is_string($raw['gridColor'])) {
        $hex = sanitize_hex_color($raw['gridColor']);
        if ($hex) {
            $out['gridColor'] = $hex;
        }
    }
    foreach (['metaBackrestAngle', 'metaHeadrestAngle'] as $i) {
        if (isset($raw[$i]) && is_numeric($raw[$i])) {
            $out[$i] = (int) round((float) $raw[$i]);
        }
    }
    if (isset($raw['femSupportType']) && is_string($raw['femSupportType'])) {
        $ft = sanitize_key($raw['femSupportType']);
        if (in_array($ft, ['ground', 'rollers'], true)) {
            $out['femSupportType'] = $ft;
        }
    }
    return $out;
}

add_filter('upload_mimes', 'fabets_upload_allow_model_mimes');
function fabets_upload_allow_model_mimes($mimes) {
    $mimes['glb'] = 'model/gltf-binary';
    $mimes['gltf'] = 'model/gltf+json';
    return $mimes;
}

add_filter('wp_check_filetype_and_ext', 'fabets_upload_fix_glb_filetype', 10, 4);
function fabets_upload_fix_glb_filetype($data, $file, $filename, $mimes) {
    if (!empty($data['ext']) && !empty($data['type'])) {
        return $data;
    }
    if (preg_match('/\.glb$/i', $filename)) {
        return array_merge((array) $data, ['ext' => 'glb', 'type' => 'model/gltf-binary']);
    }
    if (preg_match('/\.gltf$/i', $filename)) {
        return array_merge((array) $data, ['ext' => 'gltf', 'type' => 'model/gltf+json']);
    }
    return $data;
}

/**
 * Nur unsere REST-Namespace — CORS-Normalisierung nicht global auf alle wp-json-Routen loslassen.
 */
function fabets_rest_request_is_fabets_v1(WP_REST_Request $request): bool {
    $route = (string) $request->get_route();
    return $route !== '' && preg_match('#(^|/)fabets/v1/#', $route);
}

/**
 * Doppelte Access-Control-Allow-Origin (z.B. zwei „*“ werden zu „*, *“) brechen Browser-CORS komplett.
 * Entfernt zuvor aus PHP gesetzte ACAO/ACAC und setzt sie genau einmal (WP-kompatibel bei Origin).
 * Hintergrund: Kern/Plugins/Proxy duplizieren oft dieselben Header.
 *
 * Zusaetzlich Allow-Headers fuer X-Fabets-Key (Preflight), falls Origin gesetzt ist — wie zuvor.
 */
function fabets_rest_finalize_cors_headers($served, $result, $request, $server) {
    unset($server, $result);
    if (!$request instanceof WP_REST_Request || !fabets_rest_request_is_fabets_v1($request)) {
        return $served;
    }
    if (headers_sent()) {
        return $served;
    }

    header_remove('Access-Control-Allow-Origin');
    header_remove('Access-Control-Allow-Credentials');

    $origin = function_exists('get_http_origin') ? get_http_origin() : '';
    if ($origin) {
        // file:// / data: senden Origin: null — bleibt woertlich.
        if ($origin !== 'null') {
            if (function_exists('sanitize_url')) {
                $origin = sanitize_url($origin);
            } elseif (function_exists('esc_url_raw')) {
                $origin = esc_url_raw($origin);
            }
        }
        header('Access-Control-Allow-Origin: ' . $origin, true);
        header('Access-Control-Allow-Credentials: true', true);
        header('Access-Control-Allow-Methods: OPTIONS, GET, POST, PUT, PATCH, DELETE', true);
        header('Vary: Origin', false);

        $allow = [
            'Authorization',
            'Content-Type',
            'X-WP-Nonce',
            'Content-Disposition',
            'Content-MD5',
            'X-Fabets-Key',
        ];
        if (!empty($_SERVER['HTTP_ACCESS_CONTROL_REQUEST_HEADERS'])) {
            $raw = sanitize_text_field(wp_unslash($_SERVER['HTTP_ACCESS_CONTROL_REQUEST_HEADERS']));
            foreach (preg_split('/\s*,\s*/', $raw) as $h) {
                $h = trim((string) $h);
                if ($h === '') {
                    continue;
                }
                $found = false;
                foreach ($allow as $e) {
                    if (strcasecmp($e, $h) === 0) {
                        $found = true;
                        break;
                    }
                }
                if (!$found) {
                    $allow[] = $h;
                }
            }
        }
        header_remove('Access-Control-Allow-Headers');
        header('Access-Control-Allow-Headers: ' . implode(', ', $allow), true);
    }

    return $served;
}

add_filter('rest_pre_serve_request', 'fabets_rest_finalize_cors_headers', 99999, 4);

/**
 * SPA (expo-configurator): echte REST-Basis fuer dieselbe WP-Installation.
 * Nur so ist z. B. Unterordner-Install (site.tld/cms/) korrekt; sonst kann der JS-Build
 * `…/fabets/v1/studio-config` unter die falsche URL legen → 404.
 */
function fabets_output_studio_frontend_hints(): void {
    if (!function_exists('is_admin') || is_admin()) {
        return;
    }
    if (!function_exists('rest_url')) {
        return;
    }
    $rest = untrailingslashit((string) rest_url());
    if ($rest === '') {
        return;
    }
    echo '<meta name="fabets-wp-rest-base" content="' . esc_attr($rest) . "\" />\n";
}

add_action('wp_head', 'fabets_output_studio_frontend_hints', 1);

add_action('rest_api_init', function () {
    register_rest_route('fabets/v1', '/send-usdz', [
        'methods'  => 'POST',
        'callback' => 'fabets_send_usdz_mail',
        'permission_callback' => '__return_true',
    ]);
    register_rest_route('fabets/v1', '/parts', [
        'methods'  => 'GET',
        'callback' => 'fabets_get_parts',
        'permission_callback' => '__return_true',
    ]);
    register_rest_route('fabets/v1', '/parts', [
        'methods'  => 'POST',
        'callback' => 'fabets_create_part',
        'permission_callback' => '__return_true',
    ]);
    register_rest_route('fabets/v1', '/parts/(?P<id>\\d+)', [
        'methods'  => 'PATCH',
        'callback' => 'fabets_update_part',
        'permission_callback' => '__return_true',
    ]);
    /** Gleiche Logik wie PATCH (manche Server/Proxys liefern auf PATCH nur 404) */
    register_rest_route('fabets/v1', '/parts/(?P<id>\\d+)/update', [
        'methods'  => 'POST',
        'callback' => 'fabets_update_part',
        'permission_callback' => '__return_true',
    ]);
    register_rest_route('fabets/v1', '/parts/(?P<id>\\d+)', [
        'methods'  => 'DELETE',
        'callback' => 'fabets_delete_part',
        'permission_callback' => '__return_true',
    ]);
    register_rest_route('fabets/v1', '/admin/ping', [
        'methods'  => 'GET',
        'callback' => 'fabets_admin_ping',
        'permission_callback' => '__return_true',
    ]);
    register_rest_route('fabets/v1', '/projects', [
        'methods'  => 'GET',
        'callback' => 'fabets_get_projects',
        'permission_callback' => '__return_true',
    ]);
    register_rest_route('fabets/v1', '/projects', [
        'methods'  => 'POST',
        'callback' => 'fabets_save_project',
        'permission_callback' => '__return_true',
    ]);
    register_rest_route('fabets/v1', '/projects/(?P<id>[A-Za-z0-9\-_]+)', [
        'methods'  => 'PATCH',
        'callback' => 'fabets_update_project',
        'permission_callback' => '__return_true',
    ]);
    register_rest_route('fabets/v1', '/projects/(?P<id>[A-Za-z0-9\-_]+)', [
        'methods'  => 'DELETE',
        'callback' => 'fabets_delete_project',
        'permission_callback' => '__return_true',
    ]);
    register_rest_route('fabets/v1', '/studio-config', [
        'methods'  => 'GET',
        'callback' => 'fabets_get_studio_public_config',
        'permission_callback' => '__return_true',
    ]);
    register_rest_route('fabets/v1', '/studio-config', [
        'methods'  => 'PUT',
        'callback' => 'fabets_put_studio_public_config',
        'permission_callback' => '__return_true',
    ]);
    register_rest_route('fabets/v1', '/studio-config/update', [
        'methods'  => 'POST',
        'callback' => 'fabets_put_studio_public_config',
        'permission_callback' => '__return_true',
    ]);
});

add_action('admin_menu', function () {
    add_menu_page(
        'Fabets USDZ',
        'Fabets USDZ',
        'manage_options',
        'fabets-usdz-settings',
        'fabets_usdz_render_settings_page',
        'dashicons-email-alt',
        60
    );

    add_options_page(
        'Fabets USDZ',
        'Fabets USDZ',
        'manage_options',
        'fabets-usdz-settings',
        'fabets_usdz_render_settings_page'
    );

    add_submenu_page(
        'fabets-usdz-settings',
        'Fabets Daten löschen',
        'Daten löschen',
        'manage_options',
        'fabets-usdz-sweeper',
        'fabets_usdz_render_sweeper_page'
    );
});

add_filter('plugin_action_links_' . plugin_basename(__FILE__), function ($links) {
    $settings_link = '<a href="' . esc_url(admin_url('admin.php?page=fabets-usdz-settings')) . '">Settings</a>';
    array_unshift($links, $settings_link);
    return $links;
});

add_action('admin_init', function () {
    register_setting(
        'fabets_usdz_settings_group',
        FABETS_USDZ_OPTION_API_KEY,
        [
            'type' => 'string',
            'sanitize_callback' => function ($value) {
                return sanitize_text_field((string) $value);
            },
            'default' => '',
        ]
    );
    register_setting(
        'fabets_usdz_settings_group',
        FABETS_PARTS_CATEGORY_OPTION,
        [
            'type' => 'string',
            'sanitize_callback' => function ($value) {
                $n = absint($value);
                return (string) $n;
            },
            'default' => '',
        ]
    );
});

/**
 * Kategorie fuer Bauteil-Beitraege (Prop-Upload + GET /parts). Kein festes „38“ mehr noetig.
 *
 * @return int Gueltige Kategorie-Term-ID.
 */
function fabets_get_parts_category_id() {
    $from_opt = get_option(FABETS_PARTS_CATEGORY_OPTION, '');
    if ($from_opt !== '' && $from_opt !== null) {
        $id = (int) $from_opt;
        if ($id > 0 && term_exists($id, 'category')) {
            return $id;
        }
    }
    $legacy = (int) FABETS_PARTS_CATEGORY_ID;
    if ($legacy > 0 && term_exists($legacy, 'category')) {
        return $legacy;
    }
    $def = (int) get_option('default_category', 1);
    return $def > 0 ? $def : 1;
}

function fabets_usdz_get_api_key() {
    $v = trim((string) get_option(FABETS_USDZ_OPTION_API_KEY, ''));
    if ($v !== '') {
        return $v;
    }
    if (defined(FABETS_USDZ_API_KEY_LEGACY_CONSTANT)) {
        $k = trim((string) constant(FABETS_USDZ_API_KEY_LEGACY_CONSTANT));
        if ($k !== '' && $k !== 'CHANGE_ME_LONG_RANDOM_KEY') {
            return $k;
        }
    }
    return '';
}

function fabets_is_authorized_request(WP_REST_Request $request) {
    $configured_key = fabets_usdz_get_api_key();
    $provided_key = (string) $request->get_header('x-fabets-key');
    if ($provided_key === '') {
        $provided_key = sanitize_text_field((string) $request->get_param('api_key'));
    }
    return !empty($configured_key) && $provided_key === $configured_key;
}

function fabets_get_demo_projects_store() {
    $raw = get_option(FABETS_DEMO_PROJECTS_OPTION, []);
    return is_array($raw) ? $raw : [];
}

function fabets_set_demo_projects_store(array $items) {
    update_option(FABETS_DEMO_PROJECTS_OPTION, array_values($items));
}

/**
 * Menü-Anzeigenamen (Material-Katalog / Textur-Kacheln) für den Configurator.
 *
 * @param mixed $raw
 * @return array{catalogMaterialNames: array<string,string>, textureNames: array<string,string>}
 */
function fabets_sanitize_menu_label_maps($raw) {
    $out_cat = [];
    $out_tex = [];
    if (!is_array($raw)) {
        return ['catalogMaterialNames' => $out_cat, 'textureNames' => $out_tex];
    }
    $max_keys = 800;
    $buckets = [
        'catalogMaterialNames' => &$out_cat,
        'textureNames' => &$out_tex,
    ];
    foreach ($buckets as $bucket => &$ref) {
        if (!isset($raw[$bucket]) || !is_array($raw[$bucket])) {
            continue;
        }
        $n = 0;
        foreach ($raw[$bucket] as $id => $label) {
            if ($n >= $max_keys) {
                break;
            }
            $id_s = is_string($id) ? $id : (string) $id;
            $id_s = preg_replace('/[^a-zA-Z0-9._\-]/', '_', substr($id_s, 0, 220));
            if ($id_s === '') {
                continue;
            }
            $lbl = sanitize_text_field(is_string($label) ? $label : (string) $label);
            if (strlen($lbl) > 200) {
                $lbl = substr($lbl, 0, 200);
            }
            if ($lbl !== '') {
                $ref[$id_s] = $lbl;
                $n++;
            }
        }
    }
    return ['catalogMaterialNames' => $out_cat, 'textureNames' => $out_tex];
}

/**
 * @return array{updatedAt:int,menuLabels:array{catalogMaterialNames:array<string,string>,textureNames:array<string,string>}}
 */
function fabets_get_studio_public_config_bundle() {
    $raw = get_option(FABETS_STUDIO_PUBLIC_CONFIG_OPTION, []);
    if (!is_array($raw)) {
        return [
            'updatedAt' => 0,
            'menuLabels' => ['catalogMaterialNames' => [], 'textureNames' => []],
        ];
    }
    $menu_raw = isset($raw['menuLabels']) && is_array($raw['menuLabels']) ? $raw['menuLabels'] : [];

    return [
        'updatedAt' => isset($raw['updatedAt']) ? (int) $raw['updatedAt'] : 0,
        'menuLabels' => fabets_sanitize_menu_label_maps($menu_raw),
    ];
}

function fabets_get_studio_public_config(WP_REST_Request $request) {
    unset($request);
    try {
        $saved = fabets_get_studio_public_config_bundle();

        return new WP_REST_Response(
            [
                'ok' => true,
                'updatedAt' => $saved['updatedAt'],
                'menuLabels' => $saved['menuLabels'],
            ],
            200
        );
    } catch (Throwable $e) {
        return new WP_REST_Response(['ok' => false, 'error' => 'Server error'], 500);
    }
}

function fabets_put_studio_public_config(WP_REST_Request $request) {
    try {
        if (!fabets_is_authorized_request($request)) {
            return new WP_REST_Response(['ok' => false, 'error' => 'Unauthorized'], 401);
        }
        $payload = $request->get_json_params();
        if (!is_array($payload)) {
            return new WP_REST_Response(['ok' => false, 'error' => 'Invalid payload'], 400);
        }
        $menu_raw = isset($payload['menuLabels']) && is_array($payload['menuLabels']) ? $payload['menuLabels'] : [];
        $menu = fabets_sanitize_menu_label_maps($menu_raw);
        $bundle = [
            'updatedAt' => (int) floor(microtime(true) * 1000),
            'menuLabels' => $menu,
        ];
        update_option(FABETS_STUDIO_PUBLIC_CONFIG_OPTION, $bundle, false);

        return new WP_REST_Response(
            [
                'ok' => true,
                'updatedAt' => $bundle['updatedAt'],
                'menuLabels' => $menu,
            ],
            200
        );
    } catch (Throwable $e) {
        return new WP_REST_Response(['ok' => false, 'error' => 'Server error'], 500);
    }
}

function fabets_usdz_render_settings_page() {
    if (!current_user_can('manage_options')) {
        return;
    }
    ?>
    <div class="wrap">
        <h1>Fabets USDZ Einstellungen</h1>
        <p>Setze hier den API-Key. Derselbe Wert kann im Frontend als Umgebungsvariable <code>REACT_APP_USDZ_MAIL_API_KEY</code> stehen oder dort pro Sitzung eingegeben werden. Mit diesem Key sind u. a. geschützt: USDZ-Mail, gemeinsame <strong>Menü-Anzeigenamen</strong> (<code>PUT /wp-json/fabets/v1/studio-config</code>), Demo-Projekte speichern/löschen, <strong>Prop-Upload</strong> (<code>POST /wp-json/fabets/v1/parts</code>), <strong>Prop-Löschen</strong> (<code>DELETE /wp-json/fabets/v1/parts/{id}</code>, inkl. GLB und Beitragsbild in der Mediathek) sowie die Key-Prüfung <code>GET /wp-json/fabets/v1/admin/ping</code>. <strong>Öffentlich lesbar</strong>: <code>GET /wp-json/fabets/v1/studio-config</code> (nur gespeicherte Anzeige-Übersetzungen, ohne Key).</p>
        <p><strong>Prop-Upload klappt nicht?</strong> API-Key in WP und App identisch prüfen. Unter <em>Beiträge → Kategorien</em> eine Kategorie „Bauteile“ (o.ä.) anlegen und deren <strong>ID</strong> hier eintragen. Wenn das Feld leer ist, wird versucht die Legacy-ID <?php echo (int) FABETS_PARTS_CATEGORY_ID; ?> oder die <a href="<?php echo esc_url(admin_url('options-writing.php')); ?>">Standard-Kategorie</a> zu verwenden.</p>
        <form method="post" action="options.php">
            <?php settings_fields('fabets_usdz_settings_group'); ?>
            <table class="form-table" role="presentation">
                <tr>
                    <th scope="row"><label for="<?php echo esc_attr(FABETS_USDZ_OPTION_API_KEY); ?>">API-Key</label></th>
                    <td>
                        <input
                            type="text"
                            id="<?php echo esc_attr(FABETS_USDZ_OPTION_API_KEY); ?>"
                            name="<?php echo esc_attr(FABETS_USDZ_OPTION_API_KEY); ?>"
                            value="<?php echo esc_attr(fabets_usdz_get_api_key()); ?>"
                            class="regular-text"
                            autocomplete="off"
                        />
                        <p class="description">Empfohlen: 32+ Zeichen, zufaellig.</p>
                    </td>
                </tr>
                <tr>
                    <th scope="row"><label for="<?php echo esc_attr(FABETS_PARTS_CATEGORY_OPTION); ?>">Parts-Kategorie-ID</label></th>
                    <td>
                        <input
                            type="number"
                            min="0"
                            step="1"
                            id="<?php echo esc_attr(FABETS_PARTS_CATEGORY_OPTION); ?>"
                            name="<?php echo esc_attr(FABETS_PARTS_CATEGORY_OPTION); ?>"
                            value="<?php echo esc_attr((string) get_option(FABETS_PARTS_CATEGORY_OPTION, '')); ?>"
                            class="small-text"
                            placeholder="<?php echo esc_attr((string) fabets_get_parts_category_id()); ?>"
                        />
                        <p class="description">Numerische ID der Beitragskategorie fuer 3D-Bauteile (aktuell effektiv: <strong><?php echo (int) fabets_get_parts_category_id(); ?></strong>). Leer lassen nur, wenn Legacy-ID oder Standard-Kategorie reicht.</p>
                    </td>
                </tr>
            </table>
            <?php submit_button('Speichern'); ?>
        </form>
    </div>
    <?php
}

function fabets_usdz_mail_from() {
    return 'noreply@fabets.builders';
}

function fabets_usdz_mail_from_name() {
    return 'Fabets Configurator';
}

/**
 * Erlaubt GLB-URLs von fabets.builders oder von derselben Domain wie die WordPress-Site (Medienbibliothek).
 */
function fabets_is_trusted_glb_url($candidate) {
    if (!is_string($candidate) || $candidate === '') {
        return false;
    }
    $candidate = trim(wp_strip_all_tags($candidate));
    if (!preg_match('/\.(glb|gltf)(\?|$)/i', $candidate)) {
        return false;
    }
    if (strpos($candidate, 'https://fabets.builders/') === 0) {
        return true;
    }
    $parts = wp_parse_url($candidate);
    if (empty($parts['scheme']) || !in_array(strtolower($parts['scheme']), ['http', 'https'], true) || empty($parts['host'])) {
        return false;
    }
    $site = wp_parse_url(home_url('/'));
    if (empty($site['host'])) {
        return false;
    }
    $h_glb = strtolower(preg_replace('/^www\./i', '', $parts['host']));
    $h_site = strtolower(preg_replace('/^www\./i', '', $site['host']));
    return $h_glb === $h_site;
}

function fabets_extract_glb_url_from_post($post_id) {
    $meta_keys = ['glb_url', 'glb_file_url', 'part_model_url', 'model_url'];
    foreach ($meta_keys as $key) {
        $value = get_post_meta($post_id, $key, true);
        if (is_string($value) && preg_match('/\.(glb|gltf)(\?|$)/i', $value)) {
            $candidate = trim(wp_strip_all_tags($value));
            if (fabets_is_trusted_glb_url($candidate)) {
                return $candidate;
            }
        }
    }

    $content = (string) get_post_field('post_content', $post_id);
    $text = trim(wp_strip_all_tags($content));
    if (preg_match('/https?:\/\/[^\s"\'<>]+?\.(?:glb|gltf)(?:\?[^\s"\'<>]*)?/i', $text, $matches)) {
        $candidate = trim($matches[0]);
        if (fabets_is_trusted_glb_url($candidate)) {
            return $candidate;
        }
    }
    return null;
}

/**
 * Fabets-Part: richtige Kategorie und nachweisbares GLB (Meta oder Inhalt).
 *
 * @param int $post_id
 * @return bool
 */
function fabets_can_delete_part_post($post_id) {
    $post_id = (int) $post_id;
    if ($post_id <= 0) {
        return false;
    }
    if (get_post_type($post_id) !== 'post') {
        return false;
    }
    $parts_cat = fabets_get_parts_category_id();
    if (!has_term($parts_cat, 'category', $post_id)) {
        return false;
    }
    /** API-geschützt: jeder Beitrag in der Parts-Kategorie (auch nach Entfernen des GLB per PATCH). */
    return true;
}

/**
 * Loescht Part-Beitrag inkl. Beitragsbild und GLB-Attachment.
 *
 * @param int $post_id
 * @return true|WP_Error
 */
function fabets_purge_part_post_and_attachments($post_id) {
    $post_id = (int) $post_id;
    if (!fabets_can_delete_part_post($post_id)) {
        return new WP_Error(
            'fabets_bad_part',
            'Kein loeschbarer Fabets-Part (Kategorie oder GLB-Angaben passen nicht).',
            ['status' => 400]
        );
    }
    $thumb_id = (int) get_post_thumbnail_id($post_id);
    $glb_att = (int) get_post_meta($post_id, 'glb_attachment_id', true);
    if ($thumb_id > 0 && get_post_type($thumb_id) === 'attachment') {
        wp_delete_attachment($thumb_id, true);
    }
    if ($glb_att > 0 && $glb_att !== $thumb_id && get_post_type($glb_att) === 'attachment') {
        wp_delete_attachment($glb_att, true);
    }
    wp_delete_post($post_id, true);
    return true;
}

/**
 * @param string $id
 * @return bool True wenn ein Eintrag entfernt wurde.
 */
function fabets_remove_demo_project_by_id($id) {
    $id = sanitize_key((string) $id);
    if ($id === '') {
        return false;
    }
    $items = fabets_get_demo_projects_store();
    $before = count($items);
    $items = array_values(array_filter($items, function ($item) use ($id) {
        return !is_array($item) || (string) ($item['id'] ?? '') !== $id;
    }));
    if ($before === count($items)) {
        return false;
    }
    fabets_set_demo_projects_store($items);
    return true;
}

/**
 * multipart/form-data: title, description (HTML oder Fliesstext), Dateien glb (Pflicht), thumbnail (optional, png/jpeg).
 */
function fabets_create_part(WP_REST_Request $request) {
    require_once ABSPATH . 'wp-admin/includes/file.php';
    require_once ABSPATH . 'wp-admin/includes/image.php';

    try {
        if (!fabets_is_authorized_request($request)) {
            return new WP_REST_Response([
                'ok' => false,
                'error' => 'Unauthorized: API-Key fehlt/falsch oder in WP unter Fabets USDZ nicht gesetzt.',
            ], 401);
        }

        if (empty($_FILES['glb']) || !empty($_FILES['glb']['error'])) {
            $up_err = !empty($_FILES['glb']['error']) ? (int) $_FILES['glb']['error'] : 0;
            $hint = $up_err === UPLOAD_ERR_INI_SIZE || $up_err === UPLOAD_ERR_FORM_SIZE
                ? ' Datei zu gross (PHP upload_max_filesize / post_max_size).'
                : '';
            return new WP_REST_Response(['ok' => false, 'error' => 'Missing or rejected GLB file (upload error ' . $up_err . ').' . $hint], 400);
        }

        $glb = $_FILES['glb'];
        $size = isset($glb['size']) ? (int) $glb['size'] : 0;
        if ($size <= 0 || $size > FABETS_PART_GLB_MAX_FILESIZE) {
            return new WP_REST_Response(['ok' => false, 'error' => 'Invalid GLB size'], 400);
        }

        $title = isset($_POST['title']) ? sanitize_text_field(wp_unslash((string) $_POST['title'])) : '';
        if ($title === '') {
            $title = 'Unbenanntes Bauteil';
        }

        $description_raw = isset($_POST['description']) ? wp_unslash((string) $_POST['description']) : '';
        $post_content = wp_kses_post($description_raw);
        if ($post_content === '' && $description_raw !== '') {
            $post_content = wpautop(esc_html(sanitize_textarea_field($description_raw)));
        } elseif ($post_content !== '' && strpos($post_content, '<p') === false) {
            $post_content = wpautop($post_content);
        }

        $overrides = ['test_form' => false];
        $move_glb = wp_handle_upload($glb, $overrides);
        if (isset($move_glb['error'])) {
            return new WP_REST_Response(['ok' => false, 'error' => (string) $move_glb['error']], 400);
        }

        $wp_filetype = wp_check_filetype(basename($move_glb['file']), null);
        $mime = !empty($wp_filetype['type']) ? $wp_filetype['type'] : 'model/gltf-binary';

        $attachment_gl = [
            'post_mime_type' => $mime,
            'post_title' => $title,
            'post_content' => '',
            'post_status' => 'inherit',
        ];
        $attach_glb_id = wp_insert_attachment($attachment_gl, $move_glb['file'], 0);
        if (is_wp_error($attach_glb_id) || !$attach_glb_id) {
            if (!empty($move_glb['file']) && file_exists($move_glb['file'])) {
                @unlink($move_glb['file']);
            }
            return new WP_REST_Response(['ok' => false, 'error' => 'GLB attachment failed'], 500);
        }

        $meta_gl = @wp_generate_attachment_metadata($attach_glb_id, $move_glb['file']);
        if (is_array($meta_gl) && $meta_gl !== []) {
            wp_update_attachment_metadata($attach_glb_id, $meta_gl);
        } else {
            wp_update_attachment_metadata($attach_glb_id, []);
        }

        $glb_url = wp_get_attachment_url((int) $attach_glb_id);
        if (!$glb_url || !fabets_is_trusted_glb_url($glb_url)) {
            return new WP_REST_Response([
                'ok' => false,
                'error' => 'GLB-URL nach Upload wird nicht als vertrauenswuerdig akzeptiert (muss dieselbe Domain wie die Site oder fabets.builders sein). URL: ' . (string) $glb_url,
            ], 500);
        }

        $parts_category_id = fabets_get_parts_category_id();

        $thumb_id = 0;
        if (!empty($_FILES['thumbnail']) && empty($_FILES['thumbnail']['error'])) {
            $thumb = $_FILES['thumbnail'];
            $t_size = isset($thumb['size']) ? (int) $thumb['size'] : 0;
            if ($t_size > 0 && $t_size <= 8 * 1024 * 1024) {
                $move_th = wp_handle_upload($thumb, $overrides);
                if (!isset($move_th['error'])) {
                    $wp_ft = wp_check_filetype(basename($move_th['file']), null);
                    $mime_th = !empty($wp_ft['type']) ? $wp_ft['type'] : 'image/png';
                    if (strpos((string) $mime_th, 'image/') === 0) {
                        $attachment_th = [
                            'post_mime_type' => $mime_th,
                            'post_title' => $title . ' Preview',
                            'post_content' => '',
                            'post_status' => 'inherit',
                        ];
                        $thumb_id = (int) wp_insert_attachment($attachment_th, $move_th['file'], 0);
                        if ($thumb_id && !is_wp_error($thumb_id)) {
                            $meta_th = @wp_generate_attachment_metadata($thumb_id, $move_th['file']);
                            if (is_array($meta_th) && $meta_th !== []) {
                                wp_update_attachment_metadata($thumb_id, $meta_th);
                            } else {
                                wp_update_attachment_metadata($thumb_id, []);
                            }
                        } else {
                            $thumb_id = 0;
                        }
                    }
                }
            }
        }

        $excerpt_src = wp_strip_all_tags($description_raw !== '' ? $description_raw : $title);
        $post_id = wp_insert_post([
            'post_title' => $title,
            'post_content' => $post_content,
            'post_excerpt' => wp_trim_words($excerpt_src, 55, '…'),
            'post_status' => 'publish',
            'post_category' => [$parts_category_id],
        ], true);

        if (is_wp_error($post_id)) {
            return new WP_REST_Response(['ok' => false, 'error' => $post_id->get_error_message()], 500);
        }
        if (!(int) $post_id) {
            return new WP_REST_Response(['ok' => false, 'error' => 'Beitrag konnte nicht angelegt werden (post_id 0). Parts-Kategorie-ID in Fabets-Einstellungen pruefen.'], 500);
        }

        update_post_meta((int) $post_id, 'glb_url', esc_url_raw($glb_url));
        update_post_meta((int) $post_id, 'glb_attachment_id', (int) $attach_glb_id);

        if ($thumb_id > 0) {
            set_post_thumbnail((int) $post_id, $thumb_id);
        }

        return new WP_REST_Response([
            'ok' => true,
            'post_id' => (int) $post_id,
            'glbUrl' => $glb_url,
            'thumbnail' => (string) get_the_post_thumbnail_url((int) $post_id, 'medium') ?: '',
        ], 200);
    } catch (Throwable $e) {
        if (defined('WP_DEBUG') && WP_DEBUG) {
            error_log('fabets_create_part: ' . $e->getMessage());
        }
        return new WP_REST_Response([
            'ok' => false,
            'error' => (defined('WP_DEBUG') && WP_DEBUG) ? $e->getMessage() : 'Server error',
        ], 500);
    }
}

function fabets_get_parts(WP_REST_Request $request) {
    try {
        $query = new WP_Query([
            'post_type' => 'post',
            'post_status' => 'publish',
            'posts_per_page' => 200,
            'ignore_sticky_posts' => true,
            'cat' => fabets_get_parts_category_id(),
            'orderby' => 'date',
            'order' => 'DESC',
            'no_found_rows' => true,
        ]);

        $items = [];
        foreach ($query->posts as $post) {
            $post_id = (int) $post->ID;
            $glb_url = fabets_extract_glb_url_from_post($post_id);
            if (!$glb_url) {
                continue;
            }

            $thumb = get_the_post_thumbnail_url($post_id, 'medium');
            if (!$thumb) {
                $thumb = '/default-part.jpg';
            }

            $raw_content = (string) get_post_field('post_content', $post_id);
            $desc = get_the_excerpt($post_id);
            if ($desc === '' || $desc === null) {
                $desc = wp_strip_all_tags($raw_content);
            }

            $items[] = [
                'id' => $post_id,
                'name' => html_entity_decode(get_the_title($post_id), ENT_QUOTES, 'UTF-8'),
                'description' => wp_trim_words(wp_strip_all_tags($desc), 120, '…'),
                'thumbnail' => $thumb,
                'glbUrl' => $glb_url,
                'modelType' => (string) get_post_meta($post_id, 'model_type', true) ?: 'library_part',
            ];
        }

        return new WP_REST_Response([
            'ok' => true,
            'count' => count($items),
            'items' => $items,
        ], 200);
    } catch (Throwable $e) {
        return new WP_REST_Response(['ok' => false, 'error' => 'Server error'], 500);
    }
}

/**
 * JSON-Body: title?, content? (HTML/Fliesstext wie bei POST), remove_thumbnail?, remove_glb?, clear_content? (leerer Beitragstext)
 */
function fabets_update_part(WP_REST_Request $request) {
    try {
        if (!fabets_is_authorized_request($request)) {
            return new WP_REST_Response(['ok' => false, 'error' => 'Unauthorized'], 401);
        }
        $id = (int) $request->get_param('id');
        if (!fabets_can_delete_part_post($id)) {
            return new WP_REST_Response(['ok' => false, 'error' => 'Invalid part post'], 400);
        }
        $params = $request->get_json_params();
        if (!is_array($params)) {
            $params = [];
        }
        $update = ['ID' => $id];
        if (array_key_exists('title', $params)) {
            $t = sanitize_text_field((string) $params['title']);
            if ($t !== '') {
                $update['post_title'] = $t;
            }
        }
        if (!empty($params['clear_content'])) {
            $update['post_content'] = '';
            $update['post_excerpt'] = '';
        } elseif (array_key_exists('content', $params)) {
            $raw = wp_unslash((string) $params['content']);
            $post_content = wp_kses_post($raw);
            if ($post_content === '' && $raw !== '') {
                $post_content = wpautop(esc_html(sanitize_textarea_field($raw)));
            } elseif ($post_content !== '' && strpos($post_content, '<p') === false) {
                $post_content = wpautop($post_content);
            }
            $update['post_content'] = $post_content;
            $excerpt_src = wp_strip_all_tags($post_content !== '' ? $post_content : (string) ($update['post_title'] ?? get_the_title($id)));
            $update['post_excerpt'] = wp_trim_words($excerpt_src, 55, '…');
        }
        if (count($update) > 1) {
            $r = wp_update_post($update, true);
            if (is_wp_error($r)) {
                return new WP_REST_Response(['ok' => false, 'error' => $r->get_error_message()], 500);
            }
        }
        if (!empty($params['remove_thumbnail'])) {
            $tid = (int) get_post_thumbnail_id($id);
            if ($tid > 0 && get_post_type($tid) === 'attachment') {
                wp_delete_attachment($tid, true);
            }
            delete_post_thumbnail($id);
        }
        if (!empty($params['remove_glb'])) {
            $gid = (int) get_post_meta($id, 'glb_attachment_id', true);
            if ($gid > 0 && get_post_type($gid) === 'attachment') {
                wp_delete_attachment($gid, true);
            }
            delete_post_meta($id, 'glb_url');
            delete_post_meta($id, 'glb_attachment_id');
        }
        return new WP_REST_Response([
            'ok' => true,
            'post_id' => $id,
            'thumbnail' => (string) get_the_post_thumbnail_url($id, 'medium') ?: '',
            'glbUrl' => (string) fabets_extract_glb_url_from_post($id) ?: '',
        ], 200);
    } catch (Throwable $e) {
        return new WP_REST_Response(['ok' => false, 'error' => 'Server error'], 500);
    }
}

function fabets_delete_part(WP_REST_Request $request) {
    try {
        if (!fabets_is_authorized_request($request)) {
            return new WP_REST_Response(['ok' => false, 'error' => 'Unauthorized'], 401);
        }
        $id = (int) $request->get_param('id');
        $result = fabets_purge_part_post_and_attachments($id);
        if (is_wp_error($result)) {
            $data = $result->get_error_data();
            $status = is_array($data) && isset($data['status']) ? (int) $data['status'] : 400;
            return new WP_REST_Response(['ok' => false, 'error' => $result->get_error_message()], $status);
        }
        return new WP_REST_Response(['ok' => true, 'deleted' => true], 200);
    } catch (Throwable $e) {
        return new WP_REST_Response(['ok' => false, 'error' => 'Server error'], 500);
    }
}

function fabets_admin_ping(WP_REST_Request $request) {
    if (!fabets_is_authorized_request($request)) {
        return new WP_REST_Response(['ok' => false, 'error' => 'Unauthorized'], 401);
    }
    return new WP_REST_Response(['ok' => true], 200);
}

function fabets_get_projects(WP_REST_Request $request) {
    try {
        $items = fabets_get_demo_projects_store();
        usort($items, function ($a, $b) {
            $a_ts = isset($a['createdAt']) ? (int) $a['createdAt'] : 0;
            $b_ts = isset($b['createdAt']) ? (int) $b['createdAt'] : 0;
            return $b_ts <=> $a_ts;
        });
        return new WP_REST_Response([
            'ok' => true,
            'count' => count($items),
            'items' => $items,
        ], 200);
    } catch (Throwable $e) {
        return new WP_REST_Response(['ok' => false, 'error' => 'Server error'], 500);
    }
}

function fabets_save_project(WP_REST_Request $request) {
    try {
        if (!fabets_is_authorized_request($request)) {
            return new WP_REST_Response(['ok' => false, 'error' => 'Unauthorized'], 401);
        }

        $payload = $request->get_json_params();
        if (!is_array($payload)) {
            return new WP_REST_Response(['ok' => false, 'error' => 'Invalid payload'], 400);
        }

        $title = sanitize_text_field((string) ($payload['title'] ?? ''));
        if ($title === '') {
            $title = 'Unbenanntes Projekt';
        }
        $description = sanitize_textarea_field((string) ($payload['description'] ?? ''));
        $thumbnail = (string) ($payload['thumbnail'] ?? '');
        $snapshot_in = isset($payload['snapshot']) && is_array($payload['snapshot']) ? $payload['snapshot'] : [];
        $snapshot = [
            'voxels' => isset($snapshot_in['voxels']) && is_array($snapshot_in['voxels']) ? $snapshot_in['voxels'] : [],
            'paintedFaces' => isset($snapshot_in['paintedFaces']) && is_array($snapshot_in['paintedFaces']) ? $snapshot_in['paintedFaces'] : [],
            'sceneProps' => isset($snapshot_in['sceneProps']) && is_array($snapshot_in['sceneProps']) ? $snapshot_in['sceneProps'] : [],
            'sceneModels' => isset($snapshot_in['sceneModels']) && is_array($snapshot_in['sceneModels']) ? $snapshot_in['sceneModels'] : [],
            'pipeRuns' => isset($snapshot_in['pipeRuns']) && is_array($snapshot_in['pipeRuns']) ? $snapshot_in['pipeRuns'] : [],
        ];
        if (isset($snapshot_in['sceneSettings']) && is_array($snapshot_in['sceneSettings'])) {
            $san = fabets_sanitize_scene_settings($snapshot_in['sceneSettings']);
            if ($san !== []) {
                $snapshot['sceneSettings'] = $san;
            }
        }

        if ($thumbnail !== '' && strpos($thumbnail, 'data:image/') !== 0) {
            return new WP_REST_Response(['ok' => false, 'error' => 'Invalid thumbnail format'], 400);
        }

        $created_at = time() * 1000;
        $id = sanitize_key((string) ($payload['id'] ?? ''));
        if ($id === '') {
            $id = 'demo-' . $created_at . '-' . wp_generate_password(6, false, false);
        }

        $entry = [
            'id' => $id,
            'title' => $title,
            'description' => $description,
            'thumbnail' => $thumbnail,
            'snapshot' => $snapshot,
            'createdAt' => $created_at,
        ];

        $items = fabets_get_demo_projects_store();
        $items = array_values(array_filter($items, function ($item) use ($id) {
            return !is_array($item) || (string) ($item['id'] ?? '') !== $id;
        }));
        array_unshift($items, $entry);
        if (count($items) > FABETS_DEMO_PROJECTS_MAX_ITEMS) {
            $items = array_slice($items, 0, FABETS_DEMO_PROJECTS_MAX_ITEMS);
        }
        fabets_set_demo_projects_store($items);

        return new WP_REST_Response([
            'ok' => true,
            'item' => $entry,
            'count' => count($items),
        ], 200);
    } catch (Throwable $e) {
        return new WP_REST_Response(['ok' => false, 'error' => 'Server error'], 500);
    }
}

/**
 * JSON: title?, description?, clear_thumbnail? (Vorschaubild leeren)
 */
function fabets_update_project(WP_REST_Request $request) {
    try {
        if (!fabets_is_authorized_request($request)) {
            return new WP_REST_Response(['ok' => false, 'error' => 'Unauthorized'], 401);
        }
        $id = sanitize_key((string) $request->get_param('id'));
        if ($id === '') {
            return new WP_REST_Response(['ok' => false, 'error' => 'Invalid project id'], 400);
        }
        $params = $request->get_json_params();
        if (!is_array($params)) {
            $params = [];
        }
        $items = fabets_get_demo_projects_store();
        $found = false;
        $out = null;
        foreach ($items as &$item) {
            if (!is_array($item) || (string) ($item['id'] ?? '') !== $id) {
                continue;
            }
            $found = true;
            if (array_key_exists('title', $params)) {
                $item['title'] = sanitize_text_field((string) $params['title']);
            }
            if (array_key_exists('description', $params)) {
                $item['description'] = sanitize_textarea_field((string) $params['description']);
            }
            if (!empty($params['clear_thumbnail'])) {
                $item['thumbnail'] = '';
            }
            $out = $item;
            break;
        }
        unset($item);
        if (!$found) {
            return new WP_REST_Response(['ok' => false, 'error' => 'Project not found'], 404);
        }
        fabets_set_demo_projects_store($items);
        return new WP_REST_Response([
            'ok' => true,
            'item' => $out,
            'count' => count($items),
        ], 200);
    } catch (Throwable $e) {
        return new WP_REST_Response(['ok' => false, 'error' => 'Server error'], 500);
    }
}

function fabets_delete_project(WP_REST_Request $request) {
    try {
        if (!fabets_is_authorized_request($request)) {
            return new WP_REST_Response(['ok' => false, 'error' => 'Unauthorized'], 401);
        }
        $id = sanitize_key((string) $request->get_param('id'));
        if ($id === '') {
            return new WP_REST_Response(['ok' => false, 'error' => 'Invalid project id'], 400);
        }
        $did = fabets_remove_demo_project_by_id($id);
        $items = fabets_get_demo_projects_store();
        return new WP_REST_Response([
            'ok' => true,
            'deleted' => $did,
            'count' => count($items),
        ], 200);
    } catch (Throwable $e) {
        return new WP_REST_Response(['ok' => false, 'error' => 'Server error'], 500);
    }
}

function fabets_usdz_render_sweeper_page() {
    if (!current_user_can('manage_options')) {
        return;
    }
    $parts_cat = fabets_get_parts_category_id();
    $parts_query = new WP_Query([
        'post_type'           => 'post',
        'post_status'         => ['publish', 'draft', 'pending', 'private'],
        'posts_per_page'      => 100,
        'ignore_sticky_posts' => true,
        'cat'                 => $parts_cat,
        'orderby'             => 'modified',
        'order'               => 'DESC',
        'no_found_rows'       => true,
    ]);
    $demo_items = fabets_get_demo_projects_store();
    ?>
    <div class="wrap">
        <h1>Fabets Daten löschen</h1>
        <?php if (!empty($_GET['fabets_part_ok'])) : ?>
            <div class="notice notice-success is-dismissible"><p>Part wurde gelöscht.</p></div>
        <?php endif; ?>
        <?php if (!empty($_GET['fabets_demo_ok'])) : ?>
            <div class="notice notice-success is-dismissible"><p>Demo-Projekt wurde gelöscht.</p></div>
        <?php endif; ?>
        <p>Hier können eingeloggte Administratoren <strong>Props (Bauteile)</strong> inklusive zugehöriger Mediathek-Dateien und <strong>Demo-Projekte</strong> (Option <code><?php echo esc_html(FABETS_DEMO_PROJECTS_OPTION); ?></code>) entfernen. Vorsicht: Löschen ist endgültig.</p>
        <p>REST (skriptgestützt, mit API-Key): <code>DELETE <?php echo esc_html(rest_url('fabets/v1/parts/123')); ?></code></p>

        <h2 class="title">Props in Kategorie-ID <?php echo (int) $parts_cat; ?></h2>
        <table class="widefat striped">
            <thead>
                <tr>
                    <th>ID</th>
                    <th>Titel</th>
                    <th>Löschen</th>
                </tr>
            </thead>
            <tbody>
                <?php
                if (empty($parts_query->posts)) :
                    ?>
                    <tr><td colspan="3">Keine Beiträge in dieser Kategorie.</td></tr>
                    <?php
                else :
                    foreach ($parts_query->posts as $post_obj) {
                        $pid = (int) $post_obj->ID;
                        $can = fabets_can_delete_part_post($pid);
                        $title = get_the_title($pid);
                        ?>
                        <tr>
                            <td><?php echo (int) $pid; ?></td>
                            <td><?php echo esc_html($title !== '' ? $title : '(ohne Titel)'); ?>
                                <?php if (!$can) : ?>
                                    <em style="color:#646970"> — nicht als Fabets-Part löschbar (kein GLB)</em>
                                <?php endif; ?>
                            </td>
                            <td>
                                <?php if ($can) : ?>
                                    <form method="post" action="<?php echo esc_url(admin_url('admin-post.php')); ?>" style="display:inline;">
                                        <?php wp_nonce_field('fabets_sweeper_delete_part'); ?>
                                        <input type="hidden" name="action" value="fabets_sweeper_delete_part" />
                                        <input type="hidden" name="post_id" value="<?php echo (int) $pid; ?>" />
                                        <button type="submit" class="button button-small button-link-delete" onclick="return confirm('Beitrag und Medien wirklich löschen?');">Komplett löschen</button>
                                    </form>
                                <?php else : ?>
                                    —
                                <?php endif; ?>
                            </td>
                        </tr>
                        <?php
                    }
                endif;
                ?>
            </tbody>
        </table>

        <h2 class="title" style="margin-top:2em">Demo-Projekte</h2>
        <?php if (empty($demo_items)) : ?>
            <p>Keine gespeicherten Demo-Projekte.</p>
        <?php else : ?>
            <table class="widefat striped">
                <thead>
                    <tr>
                        <th>ID</th>
                        <th>Titel</th>
                        <th>Löschen</th>
                    </tr>
                </thead>
                <tbody>
                    <?php foreach ($demo_items as $row) : ?>
                        <?php if (!is_array($row)) { continue; } ?>
                        <?php
                        $did = isset($row['id']) ? sanitize_key((string) $row['id']) : '';
                        if ($did === '') { continue; }
                        $ttl = isset($row['title']) ? (string) $row['title'] : '';
                        ?>
                        <tr>
                            <td><code><?php echo esc_html($did); ?></code></td>
                            <td><?php echo esc_html($ttl !== '' ? $ttl : '—'); ?></td>
                            <td>
                                <form method="post" action="<?php echo esc_url(admin_url('admin-post.php')); ?>" style="display:inline;">
                                    <?php wp_nonce_field('fabets_sweeper_delete_demo'); ?>
                                    <input type="hidden" name="action" value="fabets_sweeper_delete_demo" />
                                    <input type="hidden" name="project_id" value="<?php echo esc_attr($did); ?>" />
                                    <button type="submit" class="button button-small button-link-delete" onclick="return confirm('Demo-Projekt wirklich löschen?');">Löschen</button>
                                </form>
                            </td>
                        </tr>
                    <?php endforeach; ?>
                </tbody>
            </table>
        <?php endif; ?>
    </div>
    <?php
}

add_action('admin_post_fabets_sweeper_delete_part', function () {
    if (!current_user_can('manage_options')) {
        wp_die(esc_html__('Unauthorized.', 'default'), '', ['response' => 403]);
    }
    check_admin_referer('fabets_sweeper_delete_part');
    $pid = (int) ($_POST['post_id'] ?? 0);
    if ($pid > 0 && fabets_can_delete_part_post($pid)) {
        fabets_purge_part_post_and_attachments($pid);
    }
    wp_safe_redirect(admin_url('admin.php?page=fabets-usdz-sweeper&fabets_part_ok=1'));
    exit;
});

add_action('admin_post_fabets_sweeper_delete_demo', function () {
    if (!current_user_can('manage_options')) {
        wp_die(esc_html__('Unauthorized.', 'default'), '', ['response' => 403]);
    }
    check_admin_referer('fabets_sweeper_delete_demo');
    $id = sanitize_key((string) ($_POST['project_id'] ?? ''));
    if ($id !== '') {
        fabets_remove_demo_project_by_id($id);
    }
    wp_safe_redirect(admin_url('admin.php?page=fabets-usdz-sweeper&fabets_demo_ok=1'));
    exit;
});

function fabets_send_usdz_mail(WP_REST_Request $request) {
    try {
        if (!fabets_is_authorized_request($request)) {
            return new WP_REST_Response(['ok' => false, 'error' => 'Unauthorized'], 401);
        }

        $email = sanitize_email((string) $request->get_param('email'));
        $subject = sanitize_text_field((string) $request->get_param('subject'));
        if (empty($subject)) {
            $subject = 'USDZ Export';
        }

        if (!is_email($email)) {
            return new WP_REST_Response(['ok' => false, 'error' => 'Invalid email'], 400);
        }

        if (empty($_FILES['file'])) {
            return new WP_REST_Response(['ok' => false, 'error' => 'Missing file'], 400);
        }

        $file = $_FILES['file'];
        if (!empty($file['error'])) {
            return new WP_REST_Response(['ok' => false, 'error' => 'Upload error: ' . (int)$file['error']], 400);
        }

        $original_name = sanitize_file_name((string) $file['name']);
        $tmp_name = (string) $file['tmp_name'];
        $size = (int) $file['size'];
        $ext = strtolower(pathinfo($original_name, PATHINFO_EXTENSION));

        if ($ext !== 'usdz') {
            return new WP_REST_Response(['ok' => false, 'error' => 'Only .usdz is allowed'], 400);
        }

        if ($size <= 0 || $size > FABETS_USDZ_MAX_FILESIZE) {
            return new WP_REST_Response(['ok' => false, 'error' => 'File too large or empty'], 400);
        }

        if (!is_uploaded_file($tmp_name)) {
            return new WP_REST_Response(['ok' => false, 'error' => 'Invalid upload'], 400);
        }

        $body = "Hallo,\n\nim Anhang findest du deinen USDZ Export von fabets.builders.\n\nViele Gruesse\nFabets Configurator";
        $headers = ['Content-Type: text/plain; charset=UTF-8'];
        $attachments = [];

        // Optional: ausgehende Absenderadresse fuer diese Mail setzen
        add_filter('wp_mail_from', 'fabets_usdz_mail_from');
        add_filter('wp_mail_from_name', 'fabets_usdz_mail_from_name');

        // Dateiname fuer den Mail-Anhang explizit setzen (wichtig fuer iPhone/QuickLook).
        $attach_callback = function ($phpmailer) use ($tmp_name, $original_name) {
            try {
                $phpmailer->addAttachment($tmp_name, $original_name, 'base64', 'model/vnd.usdz+zip');
            } catch (Exception $e) {}
        };
        add_action('phpmailer_init', $attach_callback);
        $sent = wp_mail($email, $subject, $body, $headers, $attachments);
        remove_action('phpmailer_init', $attach_callback);

        // Absender-Filter wieder entfernen
        remove_filter('wp_mail_from', 'fabets_usdz_mail_from');
        remove_filter('wp_mail_from_name', 'fabets_usdz_mail_from_name');

        if (!$sent) {
            return new WP_REST_Response(['ok' => false, 'error' => 'Mail send failed'], 500);
        }

        return new WP_REST_Response([
            'ok' => true,
            'email' => $email,
            'file' => $original_name,
        ], 200);
    } catch (Throwable $e) {
        return new WP_REST_Response(['ok' => false, 'error' => 'Server error'], 500);
    }
}
