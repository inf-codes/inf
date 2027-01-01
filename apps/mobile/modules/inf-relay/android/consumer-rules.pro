# JNA uses JNI and looks up the Rust exports by their interface method names.
-keep class com.sun.jna.** { *; }
-keep interface codes.inf.relay.Transport { *; }

# JNA 5.17 also ships desktop window helpers. The relay never calls them.
-dontwarn java.awt.Component
-dontwarn java.awt.GraphicsEnvironment
-dontwarn java.awt.HeadlessException
-dontwarn java.awt.Window
