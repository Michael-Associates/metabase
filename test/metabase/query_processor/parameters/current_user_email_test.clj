(ns metabase.query-processor.parameters.current-user-email-test
  "Michael and Associates fork: the current user email template tag
  (`:metabase.lib.schema.template-tag/current-user-email`). Each person must only ever get their own email: run
  directly, through a saved question, through a question built on one, and through the result cache, whatever values
  are sent for the tag; with nobody signed in the question must fail."
  (:require
   [clojure.test :refer :all]
   [metabase.api.common :as api]
   [metabase.lib.core :as lib]
   [metabase.lib.schema.template-tag :as lib.schema.template-tag]
   [metabase.metabot.query-analyzer.parameter-substitution :as parameter-substitution]
   [metabase.query-processor.card :as qp.card]
   [metabase.query-processor.test :as qp]
   [metabase.test :as mt]
   [metabase.util.malli.registry :as mr]
   [toucan2.core :as t2]))

(set! *warn-on-reflection* true)

(def ^:private me-tag
  {:id "8b2f6c1e-3a4d-4f5b-9c7e-2d1a0b9f8e7d", :name "me", :display-name "Me", :type :current-user-email})

(defn- native-query
  "The tag's value, with a count over ORDERS so the query takes long enough for the adaptive cache to keep it.
  `tag` is merged into the tag. The CAST is for H2, which can't type a bare `?` selected inside a subquery (as a
  question built on this one compiles it); a real question compares the tag (`WHERE email = {{me}}`), which types it."
  ([] (native-query {}))
  ([tag]
   (mt/native-query {:query         "SELECT CAST({{me}} AS VARCHAR) AS EMAIL, COUNT(*) AS N FROM ORDERS"
                     :template-tags {"me" (merge me-tag tag)}})))

(defn- email [user]
  (t2/select-one-fn :email :model/User :id (mt/user->id user)))

(defn- result-email [results]
  (ffirst (mt/rows results)))

(defn- error-message
  "The error of running `query`, whether the QP throws it or returns it."
  [query]
  (try
    (:error (qp/process-query query))
    (catch clojure.lang.ExceptionInfo e
      (ex-message e))))

(deftest ^:parallel schema-test
  (testing "the tag is valid, also with a default or required flag left over from its previous type"
    (is (mr/validate ::lib.schema.template-tag/template-tag me-tag))
    (is (mr/validate ::lib.schema.template-tag/template-tag (assoc me-tag :default "x@y.com" :required true)))))

(deftest ^:parallel each-person-gets-their-own-email-test
  (doseq [user [:rasta :crowberto]]
    (testing user
      (mt/with-test-user user
        (is (= (email user) (result-email (qp/process-query (native-query)))))))))

(deftest ^:parallel no-value-from-outside-test
  (mt/with-test-user :rasta
    (testing "a parameter aimed at the tag changes nothing (dashboards and the MCP tools pass arbitrary parameters)"
      (is (= (email :rasta)
             (result-email
              (qp/process-query
               (assoc (native-query)
                      :parameters [{:type   :string/=
                                    :target [:variable [:template-tag "me"]]
                                    :value  [(email :crowberto)]}
                                   {:type   :string/=
                                    :target [:variable [:template-tag {:id (:id me-tag)}]]
                                    :value  [(email :crowberto)]}]))))))
    (testing "a default on the tag changes nothing"
      (is (= (email :rasta)
             (result-email (qp/process-query (native-query {:default (email :crowberto)}))))))))

(deftest ^:parallel nobody-signed-in-test
  (testing "with nobody signed in (a public link, an embed, model caching) the question fails instead of running"
    (binding [api/*current-user-id* nil]
      (is (re-find #"only runs for someone signed in" (str (error-message (native-query))))))))

(deftest saved-question-test
  (mt/with-temp [:model/Card card   {:dataset_query (native-query)}
                 :model/Card nested {:dataset_query (mt/mbql-query nil {:source-table (str "card__" (:id card))})}]
    (testing "a saved question gets no parameter, so it has no filter widget"
      (is (empty? (qp.card/template-tag-parameters card))))
    (doseq [user [:rasta :crowberto]]
      (testing (str "a saved question run by " user)
        (is (= (email user)
               (result-email (mt/user-http-request user :post 202 (format "card/%d/query" (:id card)))))))
      (testing (str "a question built on it, run by " user)
        (is (= (email user)
               (result-email (mt/user-http-request user :post 202 (format "card/%d/query" (:id nested))))))))))

(deftest cached-results-stay-with-their-person-test
  (testing "the result cache keeps each person's results apart"
    (let [existing-root (t2/select-one :model/CacheConfig :model_id 0 :model "root")]
      (try
        (when existing-root
          (t2/delete! :model/CacheConfig :model_id 0 :model "root"))
        (mt/with-temp [:model/CacheConfig _    {:model_id 0
                                                :model    "root"
                                                :strategy "ttl"
                                                :config   {:multiplier 99999, :min_duration_ms 1}}
                       :model/Card        card {:dataset_query (native-query)}]
          (letfn [(run [user]
                    (mt/user-http-request user :post 202 (format "card/%d/query" (:id card))
                                          {:ignore_cache false, :collection_preview false, :parameters []}))]
            (testing "first run, stored in the cache"
              (is (= (email :rasta) (result-email (run :rasta)))))
            (let [again (run :rasta)]
              (testing "the same person again gets the cached result, so caching is on"
                (is (some? (:cached again)))
                (is (= (email :rasta) (result-email again)))))
            (testing "someone else never gets the first person's cached result"
              (is (= (email :crowberto) (result-email (run :crowberto)))))))
        (finally
          (when existing-root
            (t2/insert! :model/CacheConfig existing-root)))))))

(deftest ^:parallel query-analysis-test
  (testing "query analysis runs without anyone signed in, so the tag becomes a sample email"
    (binding [api/*current-user-id* nil]
      (is (= ["sample@example.com"]
             (:params (parameter-substitution/replace-tags (lib/query (mt/metadata-provider) (native-query)))))))))
