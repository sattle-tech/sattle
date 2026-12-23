# ML Kit finds its parts by name and makes each with its no-argument constructor. Its own rule keeps
# the classes and says nothing of the constructors, and from Android Gradle Plugin 9 on that drops
# them: scanning a bill then fails, and only in a release build. These are the rules that
# firebase-components has from 19.0.0 on. ML Kit still asks for 16.1.0.
-keep class * implements com.google.firebase.components.ComponentRegistrar { void <init>(); }
-keep,allowshrinking interface com.google.firebase.components.ComponentRegistrar
