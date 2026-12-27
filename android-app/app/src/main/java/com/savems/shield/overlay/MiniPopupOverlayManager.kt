package com.savems.shield.overlay

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ObjectAnimator
import android.content.Context
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.text.TextUtils
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import android.view.animation.OvershootInterpolator
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import com.savems.shield.engine.PopupAlertModel
import com.savems.shield.engine.RiskLevel
import kotlin.math.abs

/**
 * Contextual message-zone mini pop-up (TYPE_APPLICATION_OVERLAY).
 * Anchored in the lower-left incoming message region (just above the chat reply bar)
 * rather than as a top banner ad, displaying only the risk verdict and a concise reason.
 */
class MiniPopupOverlayManager(
    private val context: Context,
    private val onMarkSafe: (PopupAlertModel) -> Unit
) {
    private val appContext = context.applicationContext
    private val windowManager = appContext.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    private val mainHandler = Handler(Looper.getMainLooper())

    private var rootWrapper: FrameLayout? = null
    private var cardContainer: LinearLayout? = null
    private var verdictView: TextView? = null
    private var scoreBadgeView: TextView? = null
    private var reasonView: TextView? = null
    private var safeButton: TextView? = null
    private var accentStripeView: View? = null

    private var currentAlert: PopupAlertModel? = null
    private var isDragging: Boolean = false

    private val autoDismissRunnable = Runnable {
        if (!isDragging) {
            dismissWithAnimation(slideRight = false)
        }
    }

    fun canDrawOverlay(): Boolean = Settings.canDrawOverlays(appContext)

    fun showOrUpdate(alert: PopupAlertModel) {
        mainHandler.post {
            if (!canDrawOverlay()) {
                Log.w(TAG, "SYSTEM_ALERT_WINDOW permission not granted; skipping overlay.")
                return@post
            }

            val existing = currentAlert
            if (rootWrapper != null && existing != null && existing.alertKey == alert.alertKey) {
                currentAlert = alert
                bindAlertToViews(alert)
                if (!isDragging) {
                    scheduleAutoDismiss(alert.autoDismissMs)
                }
                return@post
            }

            removeOverlayImmediately()
            currentAlert = alert
            isDragging = false
            attachOverlayView(alert)
            scheduleAutoDismiss(alert.autoDismissMs)
        }
    }

    fun dismiss() {
        mainHandler.post {
            dismissWithAnimation(slideRight = false)
        }
    }

    private fun attachOverlayView(alert: PopupAlertModel) {
        val wrapper = FrameLayout(appContext).apply {
            setPadding(dp(12), dp(6), dp(12), dp(6))
            clipChildren = false
            clipToPadding = false
        }

        val card = LinearLayout(appContext).apply {
            orientation = LinearLayout.HORIZONTAL
            elevation = dp(10).toFloat()
            clipToOutline = true
        }

        // Crisp left semantic accent stripe
        val accentStripe = View(appContext).apply {
            layoutParams = LinearLayout.LayoutParams(
                dp(4),
                LinearLayout.LayoutParams.MATCH_PARENT
            )
        }
        accentStripeView = accentStripe
        card.addView(accentStripe)

        val contentColumn = LinearLayout(appContext).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), dp(10), dp(10), dp(10))
            layoutParams = LinearLayout.LayoutParams(
                0,
                LinearLayout.LayoutParams.WRAP_CONTENT,
                1f
            )
        }

        // Row 1: Risk Verdict + Score + compact "Güvenli" + Close [✕]
        val headerRow = LinearLayout(appContext).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
        }

        val titleView = TextView(appContext).apply {
            textSize = 13f
            setTypeface(Typeface.DEFAULT_BOLD)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
        }
        verdictView = titleView

        val scoreBadge = TextView(appContext).apply {
            textSize = 11f
            setTypeface(Typeface.MONOSPACE, Typeface.BOLD)
            setPadding(dp(6), dp(2), dp(6), dp(2))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                marginStart = dp(6)
            }
        }
        scoreBadgeView = scoreBadge

        val spacer = View(appContext).apply {
            layoutParams = LinearLayout.LayoutParams(0, 1, 1f)
        }

        val btnSafe = TextView(appContext).apply {
            text = "Güvenli"
            textSize = 11f
            setTypeface(Typeface.DEFAULT_BOLD)
            setTextColor(Color.parseColor("#CBD5E1"))
            setPadding(dp(8), dp(4), dp(8), dp(4))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#1E293B"))
                cornerRadius = dp(6).toFloat()
                setStroke(dp(1), Color.parseColor("#334155"))
            }
            setOnClickListener {
                val active = currentAlert ?: return@setOnClickListener
                cancelAutoDismiss()
                onMarkSafe(active)
                Toast.makeText(
                    appContext,
                    "SaveMS: Güvenli listeye eklendi",
                    Toast.LENGTH_SHORT
                ).show()
                dismissWithAnimation(slideRight = true)
            }
        }
        safeButton = btnSafe

        val closeBtn = TextView(appContext).apply {
            text = "✕"
            textSize = 13.5f
            setTypeface(Typeface.DEFAULT_BOLD)
            setTextColor(Color.parseColor("#94A3B8"))
            gravity = Gravity.CENTER
            setPadding(dp(8), dp(2), dp(2), dp(2))
            contentDescription = "Kapat"
            setOnClickListener {
                dismissWithAnimation(slideRight = false)
            }
        }

        headerRow.addView(titleView)
        headerRow.addView(scoreBadge)
        headerRow.addView(spacer)
        headerRow.addView(btnSafe)
        headerRow.addView(closeBtn)
        contentColumn.addView(headerRow)

        // Row 2: Short, clear reason why it is risky
        val shortReasonView = TextView(appContext).apply {
            textSize = 12f
            setTextColor(Color.parseColor("#E2E8F0"))
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(4)
            }
        }
        reasonView = shortReasonView
        contentColumn.addView(shortReasonView)

        card.addView(contentColumn)
        wrapper.addView(
            card,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT
            )
        )

        cardContainer = card
        rootWrapper = wrapper

        bindAlertToViews(alert)
        attachSwipeToDismiss(card)

        // Anchored in the lower-left incoming message region (just above the reply bar),
        // non-focusable so messaging apps stay completely interactive.
        val screenWidth = appContext.resources.displayMetrics.widthPixels
        val cardWidth = (screenWidth * 0.88f).toInt()
        val params = WindowManager.LayoutParams(
            cardWidth,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.BOTTOM or Gravity.START
            x = dp(4)
            y = dp(78)
        }

        try {
            windowManager.addView(wrapper, params)
            // Gentle upward settle animation right at the message location
            card.translationY = dp(28).toFloat()
            card.alpha = 0f
            card.animate()
                .translationY(0f)
                .alpha(1f)
                .setDuration(220L)
                .setInterpolator(DecelerateInterpolator())
                .start()
        } catch (e: Exception) {
            Log.e(TAG, "Failed to add mini pop-up overlay view", e)
            rootWrapper = null
            cardContainer = null
            currentAlert = null
        }
    }

    private fun bindAlertToViews(alert: PopupAlertModel) {
        val isHigh = alert.severity == RiskLevel.HIGH
        val accentColor = if (isHigh) Color.parseColor("#DC2626") else Color.parseColor("#D97706")
        val borderColor = if (isHigh) Color.parseColor("#EF4444") else Color.parseColor("#F59E0B")
        val badgeBgColor = if (isHigh) Color.parseColor("#3B1518") else Color.parseColor("#3B2811")
        val cardBgColor = Color.parseColor("#11141B")

        cardContainer?.background = GradientDrawable().apply {
            setColor(cardBgColor)
            cornerRadius = dp(12).toFloat()
            setStroke(dp(1), borderColor)
        }
        accentStripeView?.setBackgroundColor(accentColor)

        verdictView?.text = if (isHigh) "⚠ Riskli Mesaj" else "⚡ Şüpheli Mesaj"
        verdictView?.setTextColor(borderColor)

        scoreBadgeView?.text = "%${alert.score}"
        scoreBadgeView?.setTextColor(borderColor)
        scoreBadgeView?.background = GradientDrawable().apply {
            setColor(badgeBgColor)
            cornerRadius = dp(6).toFloat()
        }

        reasonView?.text = alert.subtitle.ifBlank { "Şüpheli mesaj örüntüsü" }
    }

    private fun attachSwipeToDismiss(targetCard: View) {
        val touchSlop = ViewConfiguration.get(appContext).scaledTouchSlop
        val dismissRightThreshold = dp(100).toFloat()
        val dismissDownThreshold = dp(48).toFloat()

        var downRawX = 0f
        var downRawY = 0f
        var dragMode = 0 // 0 = undecided, 1 = horizontal right, 2 = vertical down

        targetCard.setOnTouchListener { view, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downRawX = event.rawX
                    downRawY = event.rawY
                    dragMode = 0
                    isDragging = false
                    false
                }

                MotionEvent.ACTION_MOVE -> {
                    val dx = event.rawX - downRawX
                    val dy = event.rawY - downRawY

                    if (dragMode == 0) {
                        if (dx > touchSlop && abs(dx) > abs(dy)) {
                            dragMode = 1
                            isDragging = true
                            cancelAutoDismiss()
                        } else if (dy > touchSlop && abs(dy) > abs(dx)) {
                            dragMode = 2
                            isDragging = true
                            cancelAutoDismiss()
                        }
                    }

                    when (dragMode) {
                        1 -> {
                            val clampedX = dx.coerceAtLeast(0f)
                            view.translationX = clampedX
                            view.alpha = (1f - (clampedX / (dismissRightThreshold * 2.1f))).coerceIn(0.25f, 1f)
                            true
                        }
                        2 -> {
                            val clampedY = dy.coerceAtLeast(0f)
                            view.translationY = clampedY
                            view.alpha = (1f - (clampedY / (dismissDownThreshold * 2.1f))).coerceIn(0.25f, 1f)
                            true
                        }
                        else -> false
                    }
                }

                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    val wasDragging = isDragging
                    isDragging = false
                    if (!wasDragging) {
                        return@setOnTouchListener false
                    }

                    val shouldDismissRight = dragMode == 1 && view.translationX > dismissRightThreshold
                    val shouldDismissDown = dragMode == 2 && view.translationY > dismissDownThreshold

                    when {
                        shouldDismissRight -> dismissWithAnimation(slideRight = true)
                        shouldDismissDown -> dismissWithAnimation(slideRight = false)
                        else -> {
                            view.animate()
                                .translationX(0f)
                                .translationY(0f)
                                .alpha(1f)
                                .setDuration(240L)
                                .setInterpolator(OvershootInterpolator(1.1f))
                                .start()
                            currentAlert?.let { scheduleAutoDismiss(it.autoDismissMs) }
                        }
                    }
                    true
                }

                else -> false
            }
        }
    }

    private fun scheduleAutoDismiss(delayMs: Long) {
        cancelAutoDismiss()
        mainHandler.postDelayed(autoDismissRunnable, delayMs.coerceIn(3000L, 15000L))
    }

    private fun cancelAutoDismiss() {
        mainHandler.removeCallbacks(autoDismissRunnable)
    }

    private fun dismissWithAnimation(slideRight: Boolean) {
        cancelAutoDismiss()
        val card = cardContainer
        if (card == null) {
            removeOverlayImmediately()
            return
        }

        val targetProperty = if (slideRight) View.TRANSLATION_X else View.TRANSLATION_Y
        val targetValue = if (slideRight) {
            (appContext.resources.displayMetrics.widthPixels).toFloat()
        } else {
            dp(96).toFloat()
        }

        card.animate().cancel()
        val slideAnim = ObjectAnimator.ofFloat(card, targetProperty, targetValue).apply {
            duration = 190L
            interpolator = DecelerateInterpolator()
            addListener(object : AnimatorListenerAdapter() {
                override fun onAnimationEnd(animation: Animator) {
                    removeOverlayImmediately()
                }
            })
        }
        ObjectAnimator.ofFloat(card, View.ALPHA, card.alpha, 0f).apply {
            duration = 180L
            start()
        }
        slideAnim.start()
    }

    private fun removeOverlayImmediately() {
        cancelAutoDismiss()
        val wrapper = rootWrapper
        rootWrapper = null
        cardContainer = null
        verdictView = null
        scoreBadgeView = null
        reasonView = null
        safeButton = null
        accentStripeView = null
        currentAlert = null
        isDragging = false

        if (wrapper != null) {
            try {
                windowManager.removeViewImmediate(wrapper)
            } catch (_: Exception) {
                // View already detached
            }
        }
    }

    private fun dp(value: Int): Int {
        return TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            appContext.resources.displayMetrics
        ).toInt()
    }

    companion object {
        private const val TAG = "MiniPopupOverlayManager"
    }
}
