# SaveMS Shield ProGuard / R8 Rules
-keepattributes *Annotation*
-keepclassmembers class * {
    @kotlinx.serialization.SerialName <fields>;
}
-keep class com.savems.shield.network.** { *; }
-keep class com.savems.shield.data.** { *; }
