package com.savems.shield.engine

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.InputStream
import java.text.Normalizer
import java.util.Locale
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.roundToInt
import kotlin.math.sqrt

data class TokenContribution(
    val token: String,
    val weight: Double,
    val direction: String // "risk" | "safe"
)

data class TfIdfResult(
    val score: Int,
    val probability: Double,
    val latencyMs: Float,
    val modelVersion: String,
    val topContributors: List<TokenContribution>,
    val isModelLoaded: Boolean
)

class OnDeviceTfIdfClassifier private constructor(
    private val model: LoadedModel?
) {
    private data class FeatureWeight(
        val idf: Double,
        val coef: Double
    )

    private data class VectorizerBlock(
        val minN: Int,
        val maxN: Int,
        val features: Map<String, FeatureWeight>,
        val useWordBoundaries: Boolean
    )

    private data class LoadedModel(
        val modelVersion: String,
        val sublinearTf: Boolean,
        val l2Norm: Boolean,
        val intercept: Double,
        val plattA: Double,
        val plattB: Double,
        val plattSign: Double,
        val wordBlock: VectorizerBlock,
        val charBlock: VectorizerBlock
    )

    private val trLocale = Locale("tr", "TR")
    private val wordTokenRegex = Regex("""[\p{L}\p{N}]{2,}""")
    private val whitespaceRegex = Regex("""\s+""")

    val isReady: Boolean
        get() = model != null

    val modelVersion: String
        get() = model?.modelVersion ?: "Unavailable"

    fun classify(rawText: String): TfIdfResult {
        val startNs = System.nanoTime()
        val activeModel = model
        if (activeModel == null || rawText.isBlank()) {
            return TfIdfResult(
                score = 0,
                probability = 0.0,
                latencyMs = (System.nanoTime() - startNs) / 1_000_000f,
                modelVersion = activeModel?.modelVersion ?: "Not Loaded",
                topContributors = emptyList(),
                isModelLoaded = activeModel != null
            )
        }

        val normalized = preprocessTurkish(rawText)
        val contributions = mutableListOf<TokenContribution>()

        val wordScore = scoreWordBlock(normalized, activeModel.wordBlock, activeModel, contributions)
        val charScore = scoreCharBlock(normalized, activeModel.charBlock, activeModel, contributions)

        val linearLogit = activeModel.intercept + wordScore + charScore
        val calibratedLogit = activeModel.plattSign * (activeModel.plattA * linearLogit + activeModel.plattB)
        val probability = sigmoid(calibratedLogit).coerceIn(0.0, 1.0)
        val score = (probability * 100.0).roundToInt().coerceIn(0, 100)

        val topContributors = contributions
            .sortedByDescending { kotlin.math.abs(it.weight) }
            .distinctBy { it.token }
            .take(6)

        val elapsedMs = (System.nanoTime() - startNs) / 1_000_000f
        return TfIdfResult(
            score = score,
            probability = probability,
            latencyMs = elapsedMs,
            modelVersion = activeModel.modelVersion,
            topContributors = topContributors,
            isModelLoaded = true
        )
    }

    private fun preprocessTurkish(text: String): String {
        val nfc = Normalizer.normalize(text, Normalizer.Form.NFC)
        val lowered = nfc.lowercase(trLocale)
        return whitespaceRegex.replace(lowered, " ").trim()
    }

    private fun scoreWordBlock(
        normalizedText: String,
        block: VectorizerBlock,
        model: LoadedModel,
        contributions: MutableList<TokenContribution>
    ): Double {
        if (block.features.isEmpty()) return 0.0

        val tokens = wordTokenRegex.findAll(normalizedText).map { it.value }.toList()
        if (tokens.isEmpty()) return 0.0

        val counts = HashMap<String, Int>()
        for (n in block.minN..block.maxN) {
            if (tokens.size < n) continue
            for (i in 0..(tokens.size - n)) {
                val ngram = if (n == 1) {
                    tokens[i]
                } else {
                    buildString {
                        for (k in 0 until n) {
                            if (k > 0) append(' ')
                            append(tokens[i + k])
                        }
                    }
                }
                if (block.features.containsKey(ngram)) {
                    counts[ngram] = (counts[ngram] ?: 0) + 1
                }
            }
        }
        return dotProductTfIdf(counts, block.features, model, contributions, isChar = false)
    }

    private fun scoreCharBlock(
        normalizedText: String,
        block: VectorizerBlock,
        model: LoadedModel,
        contributions: MutableList<TokenContribution>
    ): Double {
        if (block.features.isEmpty()) return 0.0

        val counts = HashMap<String, Int>()
        val segments = if (block.useWordBoundaries) {
            normalizedText.split(' ').filter { it.isNotEmpty() }.map { " $it " }
        } else {
            listOf(normalizedText)
        }

        for (segment in segments) {
            val len = segment.length
            for (n in block.minN..block.maxN) {
                if (len < n) continue
                for (i in 0..(len - n)) {
                    val gram = segment.substring(i, i + n)
                    if (block.features.containsKey(gram)) {
                        counts[gram] = (counts[gram] ?: 0) + 1
                    }
                }
            }
        }
        return dotProductTfIdf(counts, block.features, model, contributions, isChar = true)
    }

    private fun dotProductTfIdf(
        counts: Map<String, Int>,
        features: Map<String, FeatureWeight>,
        model: LoadedModel,
        contributions: MutableList<TokenContribution>,
        isChar: Boolean
    ): Double {
        if (counts.isEmpty()) return 0.0

        val tfidfMap = HashMap<String, Double>(counts.size)
        var normSquared = 0.0
        for ((token, rawTf) in counts) {
            val fw = features[token] ?: continue
            val tf = if (model.sublinearTf) 1.0 + ln(rawTf.toDouble()) else rawTf.toDouble()
            val tfidf = tf * fw.idf
            tfidfMap[token] = tfidf
            normSquared += tfidf * tfidf
        }

        val norm = if (model.l2Norm && normSquared > 0.0) sqrt(normSquared) else 1.0
        var sum = 0.0
        for ((token, tfidf) in tfidfMap) {
            val fw = features[token] ?: continue
            val normalizedVal = tfidf / norm
            val delta = normalizedVal * fw.coef
            sum += delta
            if (!isChar || kotlin.math.abs(delta) >= 0.45) {
                contributions += TokenContribution(
                    token = token.trim(),
                    weight = delta,
                    direction = if (delta >= 0.0) "risk" else "safe"
                )
            }
        }
        return sum
    }

    private fun sigmoid(z: Double): Double {
        return when {
            z >= 35.0 -> 1.0
            z <= -35.0 -> 0.0
            else -> 1.0 / (1.0 + exp(-z))
        }
    }

    companion object {
        private const val TAG = "OnDeviceTfIdfClassifier"
        private const val DEFAULT_ASSET_NAME = "compact_tfidf_model.json"

        fun fromAssets(context: Context, assetName: String = DEFAULT_ASSET_NAME): OnDeviceTfIdfClassifier {
            return try {
                context.assets.open(assetName).use { stream ->
                    fromStream(stream)
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to load compact TF-IDF model from assets/$assetName", e)
                OnDeviceTfIdfClassifier(null)
            }
        }

        fun fromStream(inputStream: InputStream): OnDeviceTfIdfClassifier {
            val rawJson = inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            return fromJsonString(rawJson)
        }

        fun fromJsonString(rawJson: String): OnDeviceTfIdfClassifier {
            val root = JSONObject(rawJson)
            val modelVersion = root.optString(
                "model_version",
                root.optString("model_name", "On-Device Dual TF-IDF Classifier")
            )
            val sublinearTf = root.optBoolean("sublinear_tf", true)
            val l2Norm = root.optBoolean("l2_norm", true)
            val intercept = when {
                root.has("intercept") -> root.optDouble("intercept", 0.0)
                root.has("bias") -> root.optDouble("bias", 0.0)
                else -> 0.0
            }

            // Support optional Platt scaling parameters ("platt_calibration" from ml-pipeline uses 1/(1+exp(a*f+b)), i.e. sign=-1)
            val plattCal = root.optJSONObject("platt_calibration")
            val calibrator = root.optJSONObject("calibrator")
            val plattA = plattCal?.optDouble("a", 1.0)
                ?: calibrator?.optDouble("a", 1.0)
                ?: root.optDouble("platt_a", 1.0)
            val plattB = plattCal?.optDouble("b", 0.0)
                ?: calibrator?.optDouble("b", 0.0)
                ?: root.optDouble("platt_b", 0.0)
            val plattSign = when {
                plattCal != null -> plattCal.optDouble("sign", -1.0)
                calibrator != null -> calibrator.optDouble("sign", 1.0)
                else -> root.optDouble("platt_sign", 1.0)
            }

            val wordObj = root.optJSONObject("word")
                ?: root.optJSONObject("word_vectorizer")
            val charObj = root.optJSONObject("char")
                ?: root.optJSONObject("char_vectorizer")

            val wordBlock = if (wordObj != null) {
                parseBlock(wordObj, defaultMin = 1, defaultMax = 2, defaultWordBoundaries = false)
            } else {
                parseFlatBlock(
                    root = root,
                    vocabKey = "word_vocab",
                    idfKey = "word_idf",
                    coefKey = "word_weights",
                    altCoefKey = "word_coef",
                    defaultMin = 1,
                    defaultMax = 2,
                    useWordBoundaries = false
                )
            }

            val charBlock = if (charObj != null) {
                parseBlock(charObj, defaultMin = 3, defaultMax = 5, defaultWordBoundaries = true)
            } else {
                parseFlatBlock(
                    root = root,
                    vocabKey = "char_vocab",
                    idfKey = "char_idf",
                    coefKey = "char_weights",
                    altCoefKey = "char_coef",
                    defaultMin = 3,
                    defaultMax = 5,
                    useWordBoundaries = true
                )
            }

            val loaded = LoadedModel(
                modelVersion = modelVersion,
                sublinearTf = sublinearTf,
                l2Norm = l2Norm,
                intercept = intercept,
                plattA = plattA,
                plattB = plattB,
                plattSign = plattSign,
                wordBlock = wordBlock,
                charBlock = charBlock
            )
            return OnDeviceTfIdfClassifier(loaded)
        }

        private fun parseBlock(
            obj: JSONObject,
            defaultMin: Int,
            defaultMax: Int,
            defaultWordBoundaries: Boolean
        ): VectorizerBlock {
            val rangeArr = obj.optJSONArray("ngram_range")
            val minN = rangeArr?.optInt(0, defaultMin) ?: obj.optInt("min_n", defaultMin)
            val maxN = rangeArr?.optInt(1, defaultMax) ?: obj.optInt("max_n", defaultMax)
            val analyzer = obj.optString("analyzer", if (defaultWordBoundaries) "char_wb" else "word")
            val useWordBoundaries = analyzer == "char_wb"

            val features = HashMap<String, FeatureWeight>()
            val vocabObj = obj.optJSONObject("vocab") ?: obj.optJSONObject("vocabulary")
            val idfArr = obj.optJSONArray("idf")
            val coefArr = obj.optJSONArray("weights") ?: obj.optJSONArray("coef")

            if (vocabObj != null) {
                val keys = vocabObj.keys()
                while (keys.hasNext()) {
                    val token = keys.next()
                    val rawVal = vocabObj.opt(token)
                    when (rawVal) {
                        is JSONArray -> {
                            // Compact format: "token": [idf, weight]
                            if (rawVal.length() >= 2) {
                                features[token] = FeatureWeight(
                                    idf = rawVal.optDouble(0, 1.0),
                                    coef = rawVal.optDouble(1, 0.0)
                                )
                            }
                        }
                        is JSONObject -> {
                            // Named object format: "token": {"idf": ..., "weight": ...}
                            features[token] = FeatureWeight(
                                idf = rawVal.optDouble("idf", 1.0),
                                coef = rawVal.optDouble("weight", rawVal.optDouble("coef", 0.0))
                            )
                        }
                        is Number -> {
                            // Indexed format: "token": idx with parallel idf[] and weights[] arrays
                            val idx = rawVal.toInt()
                            if (idfArr != null && coefArr != null && idx in 0 until idfArr.length() && idx < coefArr.length()) {
                                features[token] = FeatureWeight(
                                    idf = idfArr.optDouble(idx, 1.0),
                                    coef = coefArr.optDouble(idx, 0.0)
                                )
                            }
                        }
                    }
                }
            }

            return VectorizerBlock(
                minN = minN,
                maxN = maxN,
                features = features,
                useWordBoundaries = useWordBoundaries
            )
        }

        private fun parseFlatBlock(
            root: JSONObject,
            vocabKey: String,
            idfKey: String,
            coefKey: String,
            altCoefKey: String,
            defaultMin: Int,
            defaultMax: Int,
            useWordBoundaries: Boolean
        ): VectorizerBlock {
            val vocabObj = root.optJSONObject(vocabKey)
                ?: return VectorizerBlock(defaultMin, defaultMax, emptyMap(), useWordBoundaries)
            val idfArr = root.optJSONArray(idfKey)
            val coefArr = root.optJSONArray(coefKey) ?: root.optJSONArray(altCoefKey)

            val features = HashMap<String, FeatureWeight>()
            val keys = vocabObj.keys()
            while (keys.hasNext()) {
                val token = keys.next()
                val rawVal = vocabObj.opt(token)
                if (rawVal is JSONArray && rawVal.length() >= 2) {
                    features[token] = FeatureWeight(rawVal.optDouble(0, 1.0), rawVal.optDouble(1, 0.0))
                } else if (rawVal is Number && idfArr != null && coefArr != null) {
                    val idx = rawVal.toInt()
                    if (idx in 0 until idfArr.length() && idx < coefArr.length()) {
                        features[token] = FeatureWeight(idfArr.optDouble(idx, 1.0), coefArr.optDouble(idx, 0.0))
                    }
                }
            }
            return VectorizerBlock(defaultMin, defaultMax, features, useWordBoundaries)
        }
    }
}
