<?php
/**
 * Plugin Name: Fabets USDZ Mail Endpoint
 * Description: REST endpoint fuer USDZ Upload + E-Mail Versand fuer den Expo Configurator.
 * Version: 1.5.0
 */

if (!defined('ABSPATH')) {
    exit;
}

define('FABETS_USDZ_MAX_FILESIZE', 25 * 1024 * 1024); // 25 MB
define('FABETS_USDZ_OPTION_API_KEY', 'fabets_usdz_api_key');
define('FABETS_PARTS_CATEGORY_ID', 38);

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
});

function fabets_usdz_get_api_key() {
    return (string) get_option(FABETS_USDZ_OPTION_API_KEY, '');
}

function fabets_usdz_render_settings_page() {
    if (!current_user_can('manage_options')) {
        return;
    }
    ?>
    <div class="wrap">
        <h1>Fabets USDZ Einstellungen</h1>
        <p>Setze hier den API-Key. Derselbe Wert muss im Frontend als <code>REACT_APP_USDZ_MAIL_API_KEY</code> gesetzt sein.</p>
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

function fabets_extract_glb_url_from_post($post_id) {
    $meta_keys = ['glb_url', 'glb_file_url', 'part_model_url', 'model_url'];
    foreach ($meta_keys as $key) {
        $value = get_post_meta($post_id, $key, true);
        if (is_string($value) && preg_match('/\.(glb|gltf)(\?|$)/i', $value)) {
            $candidate = trim(wp_strip_all_tags($value));
            if (strpos($candidate, 'https://fabets.builders/') === 0) {
                return $candidate;
            }
        }
    }

    $content = (string) get_post_field('post_content', $post_id);
    $text = trim(wp_strip_all_tags($content));
    if (preg_match('/https?:\/\/[^\s"\'<>]+?\.(?:glb|gltf)(?:\?[^\s"\'<>]*)?/i', $text, $matches)) {
        $candidate = trim($matches[0]);
        if (strpos($candidate, 'https://fabets.builders/') === 0) {
            return $candidate;
        }
    }
    return null;
}

function fabets_get_parts(WP_REST_Request $request) {
    try {
        $query = new WP_Query([
            'post_type' => 'post',
            'post_status' => 'publish',
            'posts_per_page' => 200,
            'ignore_sticky_posts' => true,
            'cat' => FABETS_PARTS_CATEGORY_ID,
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

            $items[] = [
                'id' => $post_id,
                'name' => html_entity_decode(get_the_title($post_id), ENT_QUOTES, 'UTF-8'),
                'description' => wp_strip_all_tags(get_the_excerpt($post_id)),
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

function fabets_send_usdz_mail(WP_REST_Request $request) {
    try {
        $configured_key = fabets_usdz_get_api_key();
        $provided_key = (string) $request->get_header('x-fabets-key');
        if ($provided_key === '') {
            $provided_key = sanitize_text_field((string) $request->get_param('api_key'));
        }
        if (empty($configured_key) || $provided_key !== $configured_key) {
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
