<?php
/**
 * Plugin Name: QEVO — кэш страниц на сервере (#5187)
 * Description: Last-Modified и 304 для страниц сайта; сброс кэша nginx при сохранении страницы.
 *
 * Страницы qevo.one кэширует пограничный nginx (10 минут, infra/nginx/conf.d/default.conf).
 * Здесь две вещи, которые nginx сам не знает:
 *
 * 1. Last-Modified — когда страница менялась: запись (её правка) или файлы темы (вёрстка),
 *    что новее. По нему браузер получает 304, если ничего не менялось, — и из кэша nginx тоже.
 * 2. Сброс при сохранении: после правки записи плагин запрашивает её адрес, главную и
 *    разделы с заголовком X-Qevo-Purge — nginx идёт мимо кэша и кладёт свежую страницу.
 *    Секрет — в wp-content/qevo-purge-secret.php (только на сервере, в git его нет):
 *    <?php define('QEVO_PURGE_SECRET', '…');  — тот же, что в /opt/teamcrm/state/site-purge.inc.
 *
 * Лежит в репозитории CRM: infra/site/mu-plugins/qevo-cache.php → /opt/qevo-site/wp/wp-content/mu-plugins/.
 */

if (!defined('ABSPATH')) {
    exit;
}

$qevo_secret_file = WP_CONTENT_DIR . '/qevo-purge-secret.php';
if (is_readable($qevo_secret_file)) {
    require_once $qevo_secret_file;
}

/** Самое новое изменение файлов темы (вёрстка, стили, скрипты) — раз в минуту, не на каждый запрос. */
function qevo_cache_theme_mtime(): int
{
    $cached = get_transient('qevo_theme_mtime');
    if ($cached !== false) {
        return (int) $cached;
    }
    $dir = get_stylesheet_directory();
    $newest = 0;
    $files = array_merge(
        glob($dir . '/*.{php,css}', GLOB_BRACE) ?: [],
        glob($dir . '/*/*.php') ?: [],
        glob($dir . '/assets/*/*.{css,js}', GLOB_BRACE) ?: []
    );
    foreach ($files as $f) {
        $t = @filemtime($f);
        if ($t && $t > $newest) {
            $newest = $t;
        }
    }
    set_transient('qevo_theme_mtime', $newest, 60);
    return $newest;
}

/** Когда страница последний раз менялась: запись или тема; 0 — не знаем (тогда без Last-Modified). */
function qevo_cache_last_modified(): int
{
    global $wpdb;
    $post = 0;
    if (is_singular()) {
        $post = (int) get_post_modified_time('U', true, get_queried_object_id());
    } elseif (is_front_page() || is_home()) {
        $post = (int) $wpdb->get_var("SELECT UNIX_TIMESTAMP(MAX(post_modified_gmt)) FROM {$wpdb->posts} WHERE post_status = 'publish' AND post_type IN ('post', 'page')");
    } else {
        return 0; // архивы, поиск, 404 — без Last-Modified
    }
    return max($post, qevo_cache_theme_mtime());
}

add_action('template_redirect', function () {
    if (is_user_logged_in() || is_preview() || is_404() || ($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'GET') {
        return;
    }
    $t = qevo_cache_last_modified();
    if ($t <= 0) {
        return;
    }
    header('Last-Modified: ' . gmdate('D, d M Y H:i:s', $t) . ' GMT');
    $since = isset($_SERVER['HTTP_IF_MODIFIED_SINCE']) ? strtotime((string) $_SERVER['HTTP_IF_MODIFIED_SINCE']) : false;
    if ($since !== false && $since >= $t) {
        status_header(304);
        exit;
    }
}, 99);

/** Адреса, которые надо обновить в кэше после правки записи. */
$GLOBALS['qevo_purge_urls'] = [];

function qevo_cache_queue_post($post_id): void
{
    $post = get_post($post_id);
    if (!$post || wp_is_post_revision($post) || wp_is_post_autosave($post) || $post->post_status !== 'publish') {
        return;
    }
    $urls = [get_permalink($post), home_url('/')];
    $archive = get_post_type_archive_link($post->post_type);
    if ($archive) {
        $urls[] = $archive;
    }
    foreach (get_object_taxonomies($post->post_type) as $tax) {
        foreach (wp_get_post_terms($post->ID, $tax) as $term) {
            if (!is_wp_error($term)) {
                $link = get_term_link($term);
                if (!is_wp_error($link)) {
                    $urls[] = $link;
                }
            }
        }
    }
    foreach ($urls as $u) {
        if ($u) {
            $GLOBALS['qevo_purge_urls'][$u] = true;
        }
    }
}

add_action('save_post', 'qevo_cache_queue_post', 99);
add_action('transition_post_status', function ($new, $old, $post) {
    // сняли с публикации — страницу надо убрать из кэша так же, как обновить
    if ($old === 'publish' && $new !== 'publish' && $post) {
        $GLOBALS['qevo_purge_urls'][get_permalink($post)] = true;
        $GLOBALS['qevo_purge_urls'][home_url('/')] = true;
    }
}, 10, 3);
add_action('customize_save_after', function () { $GLOBALS['qevo_purge_urls'][home_url('/')] = true; });
add_action('wp_update_nav_menu', function () { $GLOBALS['qevo_purge_urls'][home_url('/')] = true; });

add_action('shutdown', function () {
    if (empty($GLOBALS['qevo_purge_urls']) || !defined('QEVO_PURGE_SECRET') || QEVO_PURGE_SECRET === '') {
        return;
    }
    foreach (array_slice(array_keys($GLOBALS['qevo_purge_urls']), 0, 20) as $url) {
        wp_remote_get($url, [
            'headers' => ['X-Qevo-Purge' => QEVO_PURGE_SECRET],
            'timeout' => 8,
            'redirection' => 0,
        ]);
    }
});
