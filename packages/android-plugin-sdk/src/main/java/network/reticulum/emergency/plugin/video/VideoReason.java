package network.reticulum.emergency.plugin.video;

/** Why a video did not start, or ended by itself. The hub adds codes of its own. */
public final class VideoReason {
    public static final String NO_HOST = "no_host";
    public static final String NO_HUB = "no_hub";
    public static final String NOT_GRANTED = "not_granted";
    public static final String HOST_ERROR = "host_error";
    public static final String UNSENT = "unsent";
    public static final String NO_ANSWER = "no_answer";
    public static final String UNREACHABLE = "unreachable";
    public static final String WITHDRAWN = "withdrawn";

    private VideoReason() {}

    /** What to tell the person, and what they can do. */
    public static String explain(String reason) {
        switch (reason == null ? "" : reason) {
            case NO_HOST: return "REM is not connected to this plugin. Start REM and turn the plugin on.";
            case NO_HUB: return "REM has no connection to a hub. Videos go through the hub's video server.";
            case NOT_GRANTED: return "Allow this plugin to send live video in REM under Settings > Plugins.";
            case UNSENT: return "REM could not reach the hub. Check the connection and try again.";
            case NO_ANSWER: return "The hub did not answer. Try again.";
            case UNREACHABLE: return "The video server can't be reached from this network.";
            case WITHDRAWN: return "The hub ended this video.";
            case "unknown_command": return "This hub can't take videos from phones yet. It needs a newer RCH.";
            case "video_off": return "This hub has no video server.";
            case "publish_off": return "The hub's operator has not set an address for sending videos.";
            case "not_in_team": return "The hub does not have you in this team.";
            case "unauthorized": return "The hub's operator does not let you send videos.";
            case "stopped": return "The hub's operator stopped your video.";
            case "full": return "The hub takes no more videos now.";
            default: return "The video could not be sent. Try again.";
        }
    }
}
