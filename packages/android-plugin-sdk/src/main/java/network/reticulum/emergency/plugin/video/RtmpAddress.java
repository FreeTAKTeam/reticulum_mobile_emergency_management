package network.reticulum.emergency.plugin.video;

import java.net.URI;

/** Where a video goes. It holds a key, so {@link #toString} leaves out everything but the server. */
final class RtmpAddress {
    final boolean tls;
    final String host;
    final int port;
    /** All of the path but its last part; the whole path when it has only one part. */
    final String app;
    /** The last part of the path. Empty when the path has only one part. */
    final String streamName;

    private RtmpAddress(boolean tls, String host, int port, String app, String streamName) {
        this.tls = tls;
        this.host = host;
        this.port = port;
        this.app = app;
        this.streamName = streamName;
    }

    /** @throws IllegalArgumentException without the address in its message */
    static RtmpAddress parse(String url) {
        final URI uri;
        try {
            uri = new URI(url);
        } catch (java.net.URISyntaxException | NullPointerException error) {
            throw new IllegalArgumentException("Not a video server address");
        }
        final boolean tls = "rtmps".equalsIgnoreCase(uri.getScheme());
        final String path = uri.getRawPath() == null ? "" : uri.getRawPath().replaceFirst("^/", "");
        if ((!tls && !"rtmp".equalsIgnoreCase(uri.getScheme())) || uri.getHost() == null || path.isEmpty()) {
            throw new IllegalArgumentException("Not a video server address");
        }
        final String query = uri.getRawQuery() == null ? "" : "?" + uri.getRawQuery();
        final int slash = path.lastIndexOf('/');
        final int port = uri.getPort() > 0 ? uri.getPort() : tls ? 443 : 1935;
        return slash < 0
            ? new RtmpAddress(tls, uri.getHost(), port, path + query, "")
            : new RtmpAddress(tls, uri.getHost(), port, path.substring(0, slash), path.substring(slash + 1) + query);
    }

    /** The socket API wants an IPv6 address without its brackets. */
    String socketHost() {
        return host.startsWith("[") ? host.substring(1, host.length() - 1) : host;
    }

    String appUrl() {
        return (tls ? "rtmps://" : "rtmp://") + host + ":" + port + "/" + app;
    }

    @Override
    public String toString() {
        return (tls ? "rtmps://" : "rtmp://") + host + ":" + port;
    }
}
