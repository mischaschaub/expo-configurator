<?php
/**
 * Plugin Name: Fabets USDZ Mail Endpoint
 * Description: REST endpoint fuer USDZ Upload + E-Mail Versand fuer den Expo Configurator.
 * Version: 1.0.0
 */

if (!defined('ABSPATH')) {
    exit;
}

define('FABETS_USDZ_MAX_FILESIZE', 25 * 1024 * 1024); // 25 MB

/**
 * TODO: Diesen Key durch einen langen Zufallswert ersetzen.
 * Der gleiche Wert muss im Frontend als REACT_APP_USDZ_MAIL_API_KEY gesetzt sein.
 */
define('FABETS_USDZ_API_KEY', 'CHANGE_ME_LONG_RANDOM_KEY');

add_action('rest_api_init', function () {
    register_rest_route('fabets/v1', '/send-usdz', [
        'methods'  => 'POST',
        'callback' => 'fabets_send_usdz_mail',
        'permission_callback' => '__return_true',
    ]);
});

function fabets_send_usdz_mail(WP_REST_Request $request) {
    try {
        $provided_key = $request->get_header('x-fabets-key');
        if (empty(FABETS_USDZ_API_KEY) || $provided_key !== FABETS_USDZ_API_KEY) {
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
        $attachments = [$tmp_name];

        // Optional: ausgehende Absenderadresse fuer diese Mail setzen
        add_filter('wp_mail_from', function() {
            return 'noreply@fabets.builders';
        });
        add_filter('wp_mail_from_name', function() {
            return 'Fabets Configurator';
        });

        $sent = wp_mail($email, $subject, $body, $headers, $attachments);

        // Absender-Filter wieder entfernen
        remove_all_filters('wp_mail_from');
        remove_all_filters('wp_mail_from_name');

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
